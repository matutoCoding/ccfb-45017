/**
 * WGSL 计算着色器模块: 成像仿真 + 检测背景/差分。
 * 公式与 src/core/model.ts、pipeline-cpu.ts、detect.ts 严格对应,
 * scripts/gpu-smoke.mjs 在真实浏览器中验证可编译与指标。
 */

export const WGSL_SOURCE = /* wgsl */ `
struct Params {
  W: f32, H: f32,
  kx: f32, ky: f32, ox: f32, oy: f32,
  v0: f32, gray: f32, grayAbs: f32,
  moireAmp: f32,
  noiseSigma: f32, shotK: f32, seed: f32,
  exposure: f32, colorLuma: f32,
  demoireStrength: f32, bgSigma: f32,
  defectCount: f32, flatEnabled: f32,
  dFactor: f32, coarseW: f32, coarseH: f32,
  sigmaSmall: f32, kernelR: f32,
  bw: f32, bh: f32, kMix: f32,
  psfSigma: f32, moireLayout: f32,
  pad0: f32,
};

struct Defect {
  cx: f32, cy: f32, sx: f32, sy: f32,
  cosA: f32, sinA: f32, soft: f32, contrast: f32,
  pol: f32, typ: f32,
};

@group(0) @binding(0) var<storage, read> P: Params;
@group(0) @binding(1) var<storage, read> defects: array<Defect>;
@group(0) @binding(2) var<storage, read> flatBuf: array<f32>;
@group(0) @binding(3) var<storage, read_write> rawBuf: array<f32>;

@group(0) @binding(4) var<storage, read> corrIn: array<f32>;
@group(0) @binding(5) var<storage, read_write> corrOut: array<f32>;

@group(0) @binding(6) var<storage, read> blurSrc: array<f32>;
@group(0) @binding(7) var<storage, read_write> blurDst: array<f32>;
@group(0) @binding(8) var<storage, read> kern: array<f32>;

@group(0) @binding(9) var<storage, read> mixLow: array<f32>;
@group(0) @binding(10) var<storage, read_write> corrFinal: array<f32>;

@group(0) @binding(11) var<storage, read> downSrc: array<f32>;
@group(0) @binding(12) var<storage, read_write> coarseBuf: array<f32>;

@group(0) @binding(13) var<storage, read> upSrc: array<f32>;
@group(0) @binding(14) var<storage, read_write> bgBuf: array<f32>;

@group(0) @binding(15) var<storage, read> resCorr: array<f32>;
@group(0) @binding(16) var<storage, read> resBg: array<f32>;
@group(0) @binding(17) var<storage, read_write> diffBuf: array<f32>;
@group(0) @binding(18) var<storage, read_write> scoreBuf: array<f32>;

const PI: f32 = 3.141592653589793;
const TAU: f32 = 6.283185307179586;

fn smoothstep2(a: f32, b: f32, x: f32) -> f32 {
  let t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

fn hash2(x: i32, y: i32, seed: u32) -> f32 {
  var h: u32 = bitcast<u32>(x) * 374761393u + bitcast<u32>(y) * 668265263u + seed * 2246822519u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h) / 4294967296.0;
}

fn hashGauss(x: i32, y: i32, seed: u32) -> f32 {
  let u1 = max(1e-6, hash2(x, y, seed));
  let u2 = hash2(x, y, seed ^ 0x9e3779b9u);
  return sqrt(-2.0 * log(u1)) * cos(TAU * u2);
}

fn defectShape(d: Defect, px: f32, py: f32) -> f32 {
  let dx = px - d.cx;
  let dy = py - d.cy;
  let lx = dx * d.cosA + dy * d.sinA;
  let ly = -dx * d.sinA + dy * d.cosA;
  let soft = d.soft;
  if (d.typ < 0.5) {
    let r2 = (lx / d.sx) * (lx / d.sx) + (ly / d.sy) * (ly / d.sy);
    let p = 1.0 + soft * 1.5;
    return exp(-0.5 * pow(r2, p / 2.0));
  }
  if (d.typ < 1.5) {
    let across = exp(-0.5 * (ly / max(d.sy, 0.4)) * (ly / max(d.sy, 0.4)));
    let hl = d.sx / 2.0;
    let t = abs(lx) / hl;
    let along = 1.0 - smoothstep2(1.0 - soft * 0.55, 1.0 + soft * 0.9, t);
    return across * along;
  }
  let ax = max(d.sx / 2.0, 0.5);
  let ay = max(d.sy / 2.0, 0.5);
  let q = max(abs(lx) / ax, abs(ly) / ay);
  return 1.0 - smoothstep2(1.0 - soft * 0.6, 1.0 + soft * 0.9, q);
}

fn moireLayer(x: f32, y: f32) -> f32 {
  let u = x + 0.5;
  let v = y + 0.5;
  let focusGate = max(0.15, 1.0 - 0.7 * min(1.0, P.psfSigma / 2.2));
  let layoutAmp = select(0.5, 1.0, P.moireLayout > 0.5);
  let gate = focusGate * layoutAmp;
  let a = sin(TAU * (0.42 * u + 0.05 * v) + 0.3);
  let b = sin(TAU * (-0.04 * u + 0.36 * v) + 1.7);
  return gate * (0.6 * a + 0.4 * b);
}

/* ---------------- 成像渲染 ---------------- */
@compute @workgroup_size(256)
fn render(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  let W = u32(P.W);
  if (i >= W * u32(P.H)) { return; }
  let x = i % W;
  let y = i / W;
  let px = (f32(x) + 0.5) * P.kx + P.ox;
  let py = (f32(y) + 0.5) * P.ky + P.oy;

  var dv = 0.0;
  let nDef = u32(P.defectCount);
  for (var di: u32 = 0u; di < nDef; di = di + 1u) {
    let d = defects[di];
    let shape = defectShape(d, px, py);
    let amp = d.contrast * (128.0 / 255.0) * P.grayAbs;
    dv += d.pol * amp * shape;
  }

  let moire = moireLayer(f32(x), f32(y));
  var v = (P.v0 + dv) * (1.0 + 0.05 * moire) * flatBuf[i] * P.exposure * P.colorLuma;
  let sigmaN = P.noiseSigma + P.shotK * sqrt(max(v, 0.0));
  v += hashGauss(i32(x), i32(y), u32(P.seed) + 7u) * sigmaN;
  if (v < 0.0) { v = 0.0; }
  rawBuf[i] = v;
}

/* ---------------- 平场校正 ---------------- */
@compute @workgroup_size(256)
fn flatCorrect(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u32(P.W) * u32(P.H)) { return; }
  if (P.flatEnabled > 0.5) {
    corrOut[i] = corrIn[i] / flatBuf[i];
  } else {
    corrOut[i] = corrIn[i];
  }
}

/* ---------------- 可分离高斯模糊(H/V) ---------------- */
fn blurCommon(i: u32, horizontal: bool) {
  let bw = u32(P.bw);
  let bh = u32(P.bh);
  if (i >= bw * bh) { return; }
  let x = i % bw;
  let y = i / bw;
  let R = i32(P.kernelR);
  var s = 0.0;
  for (var t: i32 = -R; t <= R; t = t + 1) {
    var xx: i32 = i32(x) + t;
    var yy: i32 = i32(y);
    if (!horizontal) {
      xx = i32(x);
      yy = i32(y) + t;
    }
    xx = clamp(xx, 0, i32(bw) - 1);
    yy = clamp(yy, 0, i32(bh) - 1);
    let si = u32(yy) * bw + u32(xx);
    s += blurSrc[si] * kern[u32(t + R)];
  }
  blurDst[i] = s;
}

@compute @workgroup_size(256)
fn blurH(@builtin(global_invocation_id) gid: vec3<u32>) { blurCommon(gid.x, true); }

@compute @workgroup_size(256)
fn blurV(@builtin(global_invocation_id) gid: vec3<u32>) { blurCommon(gid.x, false); }

/* ---------------- 摩尔纹混合 ---------------- */
@compute @workgroup_size(256)
fn demMix(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u32(P.W) * u32(P.H)) { return; }
  corrFinal[i] = corrIn[i] * (1.0 - P.kMix) + mixLow[i] * P.kMix;
}

/* ---------------- 金字塔下采样(块平均) ---------------- */
@compute @workgroup_size(256)
fn downsample(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  let cw = u32(P.coarseW);
  let ch = u32(P.coarseH);
  if (i >= cw * ch) { return; }
  let cx = i % cw;
  let cy = i / cw;
  let d = u32(P.dFactor);
  let W = u32(P.W);
  let H = u32(P.H);
  let x0 = cx * d;
  let y0 = cy * d;
  let x1 = min(W, x0 + d);
  let y1 = min(H, y0 + d);
  var sum = 0.0;
  var n = 0.0;
  for (var yy = y0; yy < y1; yy = yy + 1u) {
    for (var xx = x0; xx < x1; xx = xx + 1u) {
      sum += downSrc[yy * W + xx];
      n += 1.0;
    }
  }
  coarseBuf[i] = sum / max(n, 1.0);
}

/* ---------------- 双线性上采样 ---------------- */
@compute @workgroup_size(256)
fn upsample(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  let W = u32(P.W);
  let H = u32(P.H);
  if (i >= W * H) { return; }
  let x = i % W;
  let y = i / W;
  let sw = P.coarseW;
  let sh = P.coarseH;
  let fx = (f32(x) + 0.5) * (sw / f32(W)) - 0.5;
  let fy = (f32(y) + 0.5) * (sh / f32(H)) - 0.5;
  let x0 = floor(fx);
  let y0 = floor(fy);
  let wx = fx - x0;
  let wy = fy - y0;
  let xa = clamp(i32(x0), 0, i32(sw) - 1);
  let xb = clamp(i32(x0) + 1, 0, i32(sw) - 1);
  let ya = clamp(i32(y0), 0, i32(sh) - 1);
  let yb = clamp(i32(y0) + 1, 0, i32(sh) - 1);
  let v00 = upSrc[u32(ya) * u32(sw) + u32(xa)];
  let v10 = upSrc[u32(ya) * u32(sw) + u32(xb)];
  let v01 = upSrc[u32(yb) * u32(sw) + u32(xa)];
  let v11 = upSrc[u32(yb) * u32(sw) + u32(xb)];
  let top = v00 + (v10 - v00) * wx;
  let bot = v01 + (v11 - v01) * wx;
  bgBuf[i] = top + (bot - top) * wy;
}

/* ---------------- 残差/差分 ---------------- */
@compute @workgroup_size(256)
fn residual(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u32(P.W) * u32(P.H)) { return; }
  let c = resCorr[i];
  let b = resBg[i];
  let d = c - b;
  diffBuf[i] = d;
  scoreBuf[i] = d / max(b, 1e-4);
}
`;
