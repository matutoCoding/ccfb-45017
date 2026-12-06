// ============================================================
// WGSL 着色器源码（成像 + 预处理 + 检测核心）
// 数学语义与 src/core/model.ts、pipeline-cpu.ts 保持一致。
// 所有标量参数通过 storage buffer 中的全 f32 Params 结构传入
// （storage 布局下 f32 成员 tightly packed，与 JS Float32Array 同序）。
// ============================================================

/** Params 结构字段顺序 —— 必须与下面 WGSL struct Params 完全一致 */
export const PARAM_FIELDS = [
  'width', 'height', 'mmPerPx', 'grayCode', 'gamma', 'peakLum',
  'arrangement', 'subPitchXFrac', 'subPitchYFrac', 'fill', 'diamondPhase', 'nativeUneven',
  'panelWMm', 'panelHMm', 'panelResX', 'panelResY',
  'cg0', 'cg1', 'cg2', 'co0', 'co1', 'co2',
  'psfSigma', 'exposureGain', 'noiseSigma', 'shotK', 'prnuAmt', 'vignetteAmt', 'darkLevel', 'seed',
  'ffcStrength', 'moireSigma', 'moireEnabled',
  'blurSigma', 'blurDir',
  'bgSigma', 'defectCount', 'ss',
  'pad0', 'pad1', 'pad2', 'pad3',
] as const;

export const PARAM_COUNT = PARAM_FIELDS.length; // 42

export const MAX_DEFECTS = 512;
export const DEFECT_FLOATS = 16;

/** 缺陷 GPU 结构字段（16 floats = 64 bytes） */
export const DEFECT_FIELDS = [
  'cx', 'cy', 'w', 'h', 'amp', 'angle', 'kind', 'shape', 'area', 'seed',
  'p0', 'p1', 'p2', 'p3', 'p4', 'p5',
] as const;

const COMMON = /* wgsl */ `
struct Params {
  width: f32, height: f32, mmPerPx: f32, grayCode: f32, gamma: f32, peakLum: f32,
  arrangement: f32, subPitchXFrac: f32, subPitchYFrac: f32, fill: f32, diamondPhase: f32, nativeUneven: f32,
  panelWMm: f32, panelHMm: f32, panelResX: f32, panelResY: f32,
  cg0: f32, cg1: f32, cg2: f32, co0: f32, co1: f32, co2: f32,
  psfSigma: f32, exposureGain: f32, noiseSigma: f32, shotK: f32, prnuAmt: f32, vignetteAmt: f32, darkLevel: f32, seed: f32,
  ffcStrength: f32, moireSigma: f32, moireEnabled: f32,
  blurSigma: f32, blurDir: f32,
  bgSigma: f32, defectCount: f32, ss: f32,
  pad0: f32, pad1: f32, pad2: f32, pad3: f32,
};

struct DefectG {
  cx: f32, cy: f32, w: f32, h: f32,
  amp: f32, angle: f32, kind: f32, shape: f32,
  area: f32, seed: f32,
  p0: f32, p1: f32, p2: f32, p3: f32, p4: f32, p5: f32,
};

fn hash2(ix: u32, iy: u32, seed: u32) -> f32 {
  var h: u32 = ix * 374761393u + iy * 668265263u + seed * 2246822519u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h) / 4294967296.0;
}

fn rand2(ix: u32, iy: u32, salt: u32, seed: u32) -> f32 {
  return hash2(ix + salt * 2654435761u, iy + salt * 2246822519u, seed + salt * 3266489917u);
}

fn gaussRand(ix: u32, iy: u32, salt: u32, seed: u32) -> f32 {
  let u = max(rand2(ix, iy, salt, seed), 0.000000000001);
  let v = rand2(ix, iy, salt + 17u, seed);
  return sqrt(-2.0 * log(u)) * cos(6.28318530718 * v);
}

fn codeToLinear(code: f32, gamma: f32) -> f32 {
  let c = clamp(code, 0.0, 255.0);
  return pow(c / 255.0, gamma);
}

fn lum3(c: vec3f) -> f32 {
  return 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z;
}

fn lobe(nx: f32, ny: f32, cx: f32, cy: f32, sx: f32, sy: f32, amp: f32) -> f32 {
  return amp * exp(-(((nx - cx) * (nx - cx)) / (2.0 * sx * sx) + ((ny - cy) * (ny - cy)) / (2.0 * sy * sy)));
}

// 与 model.ts nativeCodeDelta 同式
fn nativeDelta(ux: f32, uy: f32, p: Params) -> f32 {
  if (p.nativeUneven <= 0.0) { return 0.0; }
  let nx = (ux + p.panelWMm * 0.5) / p.panelWMm;
  let ny = (uy + p.panelHMm * 0.5) / p.panelHMm;
  let v =
    lobe(nx, ny, 0.30, 0.32, 0.22, 0.30, 1.0) +
    lobe(nx, ny, 0.72, 0.68, 0.20, 0.26, -0.75) +
    lobe(nx, ny, 0.52, 0.50, 0.42, 0.42, 0.55) +
    lobe(nx, ny, 0.18, 0.82, 0.16, 0.18, -0.45);
  return p.nativeUneven * v;
}

// 与 model.ts defectProfileAt 同式
fn defectProfile(d: DefectG, ux: f32, uy: f32) -> f32 {
  let dx = ux - d.cx;
  let dy = uy - d.cy;
  let c = cos(d.angle);
  let s = sin(d.angle);
  let lx = dx * c + dy * s;
  let ly = -dx * s + dy * c;
  let w0 = max(d.w * 0.5, 0.000001);
  let h0 = max(d.h * 0.5, 0.000001);
  if (d.kind < 0.5) {
    let r2 = (lx * lx + ly * ly) / (w0 * w0);
    if (d.shape > 0.5) { return exp(-r2 * r2); }
    return exp(-r2);
  } else if (d.kind < 1.5) {
    var along: f32;
    if (d.shape > 0.5) {
      along = exp(-pow(abs(lx / w0), 6.0));
    } else {
      along = exp(-(lx / w0) * (lx / w0));
    }
    let across = exp(-(ly / h0) * (ly / h0));
    return along * across;
  }
  if (d.shape > 0.5) {
    return exp(-pow(abs(lx / w0), 6.0) - pow(abs(ly / h0), 6.0));
  }
  return exp(-(lx / w0) * (lx / w0) - (ly / h0) * (ly / h0));
}

// 与 model.ts subpixelEmitLinear 同式（lin 为已 gamma 化的三通道线性值）
fn subpixelEmit(ux: f32, uy: f32, lin: vec3f, p: Params) -> vec3f {
  let pitchX = p.panelWMm / p.panelResX;
  let pitchY = p.panelHMm / p.panelResY;
  let lx = (ux + p.panelWMm * 0.5) / pitchX;
  let ly = (uy + p.panelHMm * 0.5) / pitchY;

  if (p.arrangement < 0.5) {
    // RGB 条状：每逻辑像素 3 个竖直子像素
    let sx = p.subPitchXFrac;
    let sy = p.subPitchYFrac;
    let sc = lx / sx;
    let ciI = i32(floor(sc));
    let fx = sc - floor(sc);
    let fy = ly - floor(ly);
    let dx = fx - 0.5;
    let dy = fy - 0.5;
    let insideX = abs(dx) <= p.fill * 0.5;
    let insideY = abs(dy) <= sy * p.fill * 0.5;
    if (insideX && insideY) {
      let chI = ((ciI % 3) + 3) % 3;
      var out = vec3f(0.0);
      if (chI == 0) { out.x = lin.x; }
      else if (chI == 1) { out.y = lin.y; }
      else { out.z = lin.z; }
      return out;
    }
    return vec3f(0.0);
  }

  // 钻石排列：错位菱形晶格，颜色槽 [G,R,G,B]，奇数行错位半格并换相
  let sx = p.subPitchXFrac;
  let sy = p.subPitchYFrac;
  let rF = ly / sy;
  let rI = i32(floor(rF));
  let fy = rF - floor(rF);
  var rowOffset = 0.0;
  if ((rI % 2) != 0) { rowOffset = sx * 0.5; }
  rowOffset = rowOffset + p.diamondPhase;
  let cc = (lx - rowOffset) / sx;
  let ciI = i32(floor(cc));
  let fx = cc - floor(cc);
  let dx = fx - 0.5;
  let dy = fy - 0.5;
  let rhombus = abs(dx) / (p.fill * 0.5) + abs(dy) / (p.fill * 0.5);
  if (rhombus <= 1.0) {
    let parity = ((rI % 2) + 2) % 2;
    let slot = (((ciI + parity * 2) % 4) + 4) % 4;
    var out = vec3f(0.0);
    if (slot == 0 || slot == 2) { out.y = lin.y; }
    else if (slot == 1) { out.x = lin.x; }
    else { out.z = lin.z; }
    return out;
  }
  return vec3f(0.0);
}

// 一维周期发光带重叠长度（与 model.ts periodicBandOverlap 同式）
fn bandOverlap(a: f32, b: f32, period: f32, bandWidth: f32, centerFrac: f32) -> f32 {
  if (b <= a || period <= 0.0) { return 0.0; }
  let k0 = i32(floor(a / period)) - 1;
  let k1 = i32(floor(b / period)) + 1;
  var total = 0.0;
  for (var k: i32 = k0; k <= k1; k = k + 1) {
    let center = f32(k) * period + centerFrac * period;
    let lo = center - bandWidth * 0.5;
    let hi = center + bandWidth * 0.5;
    let ov = min(b, hi) - max(a, lo);
    if (ov > 0.0) { total = total + ov; }
  }
  return total;
}

// RGB 条状面板：相机像素方形脚印内的解析亚像素面积积分
fn integrateStripe(centerUx: f32, centerUy: f32, halfMm: f32, lin: vec3f, p: Params) -> vec3f {
  let pitchX = p.panelWMm / p.panelResX;
  let pitchY = p.panelHMm / p.panelResY;
  let pSub = pitchX * p.subPitchXFrac;
  let t0 = centerUx + p.panelWMm * 0.5 - halfMm;
  let t1 = centerUx + p.panelWMm * 0.5 + halfMm;
  let s0 = centerUy + p.panelHMm * 0.5 - halfMm;
  let s1 = centerUy + p.panelHMm * 0.5 + halfMm;
  let yOv = bandOverlap(s0, s1, pitchY, p.fill * p.subPitchYFrac * pitchY, 0.5);
  let area = 4.0 * halfMm * halfMm;
  var out = vec3f(0.0);
  for (var c: u32 = 0u; c < 3u; c = c + 1u) {
    let cf = (f32(c) + 0.5) / 3.0;
    let xOv = bandOverlap(t0, t1, pitchX, p.fill * pSub, cf);
    let lv = select(select(lin.z, lin.x, c == 0u), lin.y, c == 1u);
    out[c] = lv * (xOv * yOv) / area;
  }
  return out;
}
`;
export const SHADER_RENDER = COMMON + /* wgsl */ `
@group(0) @binding(0) var<storage, read> P: Params;
@group(0) @binding(1) var<storage, read> Defs: array<DefectG>;
@group(0) @binding(2) var SceneTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn renderMain(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(P.width);
  let H = u32(P.height);
  if (gid.x >= W || gid.y >= H) { return; }
  // 缺陷/固有不均为 mm 尺度平滑场：按相机像素中心求值一次
  let centerUx = (f32(gid.x) + 0.5 - P.width * 0.5) * P.mmPerPx;
  let centerUy = (f32(gid.y) + 0.5 - P.height * 0.5) * P.mmPerPx;
  var delta = nativeDelta(centerUx, centerUy, P);
  let dc = u32(P.defectCount);
  for (var i: u32 = 0u; i < dc; i = i + 1u) {
    delta = delta + Defs[i].amp * defectProfile(Defs[i], centerUx, centerUy);
  }
  // gamma 线性化每像素一次
  let lin = vec3f(
    codeToLinear(P.grayCode * P.cg0 + P.co0 + delta, P.gamma),
    codeToLinear(P.grayCode * P.cg1 + P.co1 + delta, P.gamma),
    codeToLinear(P.grayCode * P.cg2 + P.co2 + delta, P.gamma)
  );
  // 亚像素积分：RGB 条状用解析面积积分（精确像素孔径）；钻石用 8×8 抽点
  var scene: vec3f;
  if (P.arrangement < 0.5) {
    scene = integrateStripe(centerUx, centerUy, P.mmPerPx * 0.5, lin, P);
  } else {
    var acc = vec3f(0.0);
    for (var sy: u32 = 0u; sy < 8u; sy = sy + 1u) {
      for (var sx: u32 = 0u; sx < 8u; sx = sx + 1u) {
        let fx = f32(gid.x) + (f32(sx) + 0.5) / 8.0 - P.width * 0.5;
        let fy = f32(gid.y) + (f32(sy) + 0.5) / 8.0 - P.height * 0.5;
        let ux = fx * P.mmPerPx;
        let uy = fy * P.mmPerPx;
        acc = acc + subpixelEmit(ux, uy, lin, P);
      }
    }
    scene = acc / 64.0;
  }
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  textureStore(SceneTex, coord, vec4f(scene, 1.0));
}
`;

/** Pass 2：平场增益图（暗角 + PRNU）→ FlatTex(r32) */
export const SHADER_FLAT = COMMON + /* wgsl */ `
@group(0) @binding(0) var<storage, read> P: Params;
@group(0) @binding(1) var FlatTex: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn flatMain(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= u32(P.width) || gid.y >= u32(P.height)) { return; }
  let nx = ((f32(gid.x) + 0.5) / P.width) * 2.0 - 1.0;
  let ny = ((f32(gid.y) + 0.5) / P.height) * 2.0 - 1.0;
  let rad2 = nx * nx + ny * ny;
  let vignette = 1.0 - P.vignetteAmt * rad2 * 0.5;
  let flatSeed = u32(P.seed) ^ 0x9e3779b9u;
  let prnu = 1.0 + P.prnuAmt * (hash2(gid.x, gid.y, flatSeed) - 0.5) * 2.0;
  let G = max(0.35, vignette * prnu);
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  textureStore(FlatTex, coord, vec4f(G, 0.0, 0.0, 1.0));
}
`;

/** Pass 3：相机响应（曝光 × 平场 + 暗电平 + 散粒/读出噪声 + 截断）→ RawTex(D) */
export const SHADER_CAMERA = COMMON + /* wgsl */ `
@group(0) @binding(0) var<storage, read> P: Params;
@group(0) @binding(1) var PsfTex: texture_2d<f32>;
@group(0) @binding(2) var FlatTex: texture_2d<f32>;
@group(0) @binding(3) var RawTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn cameraMain(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= u32(P.width) || gid.y >= u32(P.height)) { return; }
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let psf = textureLoad(PsfTex, coord, 0);
  let G = textureLoad(FlatTex, coord, 0).x;
  let seedU = u32(P.seed);
  var raw = vec3f(0.0);
  for (var c: u32 = 0u; c < 3u; c = c + 1u) {
    let sig = psf[c] * P.exposureGain * G + P.darkLevel;
    let nz = gaussRand(gid.x, gid.y, c * 1013u + 11u, seedU);
    let shot = sqrt(max(sig, 0.0)) * P.shotK;
    let v = sig + nz * (P.noiseSigma + shot);
    raw[c] = clamp(v, 0.0, 1.0);
  }
  textureStore(RawTex, coord, vec4f(raw, 1.0));
}
`;

/** Pass 4：平场校正（强度混合）→ CorrTex(A 复用) */
export const SHADER_FFC = COMMON + /* wgsl */ `
@group(0) @binding(0) var<storage, read> P: Params;
@group(0) @binding(1) var RawTex: texture_2d<f32>;
@group(0) @binding(2) var FlatTex: texture_2d<f32>;
@group(0) @binding(3) var CorrTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn ffcMain(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= u32(P.width) || gid.y >= u32(P.height)) { return; }
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let raw = textureLoad(RawTex, coord, 0).rgb;
  let G = max(textureLoad(FlatTex, coord, 0).x, 0.2);
  let k = P.ffcStrength;
  let corrected = (raw - vec3f(P.darkLevel)) / vec3f(G);
  let outc = mix(raw, corrected, k);
  textureStore(CorrTex, coord, vec4f(outc, 1.0));
}
`;

/** Pass 5：可分离高斯（17 抽头，间距 3σ/8，线性采样，clamp 边界）。
 *  blurDir=0 水平，=1 垂直；RGBA 全通道。使用独立的 4-f32 参数块，
 *  便于同一编码序列中 H/V 与不同 sigma 的多次模糊各自绑定。 */
export const SHADER_BLUR = /* wgsl */ `
struct BParams { width: f32, height: f32, sigma: f32, dir: f32 };

@group(0) @binding(0) var<storage, read> BP: BParams;
@group(0) @binding(1) var SrcTex: texture_2d<f32>;
@group(0) @binding(2) var Samp: sampler;
@group(0) @binding(3) var DstTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn blurMain(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= u32(BP.width) || gid.y >= u32(BP.height)) { return; }
  let sigma = max(BP.sigma, 0.01);
  let step = (3.0 * sigma) / 8.0;
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var kI: i32 = -8; kI <= 8; kI = kI + 1) {
    let off = f32(kI) * step;
    let w = exp(-(off * off) / (2.0 * sigma * sigma));
    wsum = wsum + w;
    var pix: vec2f;
    if (BP.dir < 0.5) {
      pix = vec2f(f32(gid.x) + 0.5 + off, f32(gid.y) + 0.5);
    } else {
      pix = vec2f(f32(gid.x) + 0.5, f32(gid.y) + 0.5 + off);
    }
    let uv = pix / vec2f(BP.width, BP.height);
    acc = acc + textureSampleLevel(SrcTex, Samp, uv, 0.0) * w;
  }
  acc = acc / wsum;
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  textureStore(DstTex, coord, acc);
}
`;

/** Pass 6：背景差分（预处理亮度 − 高斯背景亮度）→ DiffTex(r32)。
 *  背景纹理为对 proc RGBA 的高斯模糊；线性亮度可交换，等价于亮度图模糊。 */
export const SHADER_DIFF = /* wgsl */ `
fn lum3(c: vec3f) -> f32 {
  return 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z;
}

@group(0) @binding(0) var ProcTex: texture_2d<f32>;
@group(0) @binding(1) var BgTex: texture_2d<f32>;
@group(0) @binding(2) var DiffTex: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn diffMain(@builtin(global_invocation_id) gid: vec3u) {
  let dims = vec2u(textureDimensions(ProcTex));
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let g = lum3(textureLoad(ProcTex, coord, 0).rgb);
  let b = lum3(textureLoad(BgTex, coord, 0).rgb);
  textureStore(DiffTex, coord, vec4f(g - b, 0.0, 0.0, 1.0));
}
`;

/** Pass 7：显示色调映射（线性 → gamma 编码）→ DispTex(rgba8unorm) */
export const SHADER_TONEMAP = /* wgsl */ `
@group(0) @binding(0) var SrcTex: texture_2d<f32>;
@group(0) @binding(1) var DispTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn tonemapMain(@builtin(global_invocation_id) gid: vec3u) {
  let dims = vec2u(textureDimensions(SrcTex));
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let c = textureLoad(SrcTex, coord, 0).rgb;
  let enc = pow(clamp(c, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
  let outc = clamp(enc * 1.06 - 0.012, vec3f(0.0), vec3f(1.0));
  textureStore(DispTex, coord, vec4f(outc, 1.0));
}
`;

/** Pass 8：r32 差分图的可分离整数高斯平滑（阈值前匹配滤波）。
 *  BParams: width, height, sigma, dir(0=H 1=V)；9 抽头半径随 sigma。 */
export const SHADER_SMOOTH_R32 = /* wgsl */ `
struct SParams { width: f32, height: f32, sigma: f32, dir: f32 };

@group(0) @binding(0) var<storage, read> SP: SParams;
@group(0) @binding(1) var SrcTex: texture_2d<f32>;
@group(0) @binding(2) var DstTex: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn smoothR32Main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= u32(SP.width) || gid.y >= u32(SP.height)) { return; }
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let sigma = max(SP.sigma, 0.05);
  let radius = clamp(i32(ceil(sigma * 2.0)), 1, 5);
  var acc = 0.0;
  var wsum = 0.0;
  for (var kI: i32 = -5; kI <= 5; kI = kI + 1) {
    if (abs(kI) > radius) { continue; }
    let w = exp(-(f32(kI) * f32(kI)) / (2.0 * sigma * sigma));
    wsum = wsum + w;
    var sc: vec2<i32>;
    if (SP.dir < 0.5) {
      sc = vec2<i32>(clamp(i32(gid.x) + kI, 0, i32(SP.width) - 1), i32(gid.y));
    } else {
      sc = vec2<i32>(i32(gid.x), clamp(i32(gid.y) + kI, 0, i32(SP.height) - 1));
    }
    acc = acc + textureLoad(SrcTex, sc, 0).x * w;
  }
  textureStore(DstTex, coord, vec4f(acc / wsum, 0.0, 0.0, 1.0));
}
`;

export const SHADERS = {
  render: SHADER_RENDER,
  flat: SHADER_FLAT,
  camera: SHADER_CAMERA,
  ffc: SHADER_FFC,
  blur: SHADER_BLUR,
  diff: SHADER_DIFF,
  tonemap: SHADER_TONEMAP,
  smoothR32: SHADER_SMOOTH_R32,
} as const;
