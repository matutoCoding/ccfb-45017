// ============================================================
// CPU 参考管线：成像仿真 → 平场/摩尔纹预处理 → 背景估计+差分
// → 阈值分割 → 连通域 + 合并 + 尺寸过滤。
// 与 src/gpu/shaders.ts 的 WGSL 实现保持同一算法与常量，
// 用于 scripts/validate.ts 的 KPI 验收，以及浏览器无 WebGPU 时的回退。
// ============================================================
import type {
  CameraParams, ColorPreset, DetectParams, DetectedComponent,
  PanelSpec, PreprocessParams, DefectInstance,
} from './types';
import {
  cameraGeometry, channelCodes, codeToLinear, defectCodeDelta, gaussian,
  hash2, luminance, mulberry32, nativeCodeDelta, subpixelEmitLinear,
  integrateStripePixel, type CameraGeometry,
} from './model';

export const SHOT_NOISE_K = 1 / 200; // 散粒噪声系数（满阱归一化）
export const DARK_LEVEL = 0.002;

export interface CpuFrame {
  width: number;
  height: number;
  geometry: CameraGeometry;
  /** 镜头 PSF 之后、相机响应之前的场景线性 RGB（W*H*3） */
  sceneRGB: Float32Array;
  /** 相机输出（曝光/平场/噪声后）线性 RGB */
  rawRGB: Float32Array;
  /** 预处理后 RGB（FFC + 摩尔纹低通） */
  procRGB: Float32Array;
  /** 预处理后亮度图（检测输入） */
  gray: Float32Array;
  /** 平场增益图 */
  flatG: Float32Array;
  captureMs: number;
}

// ---------------- 可分离高斯模糊（17 抽头、间距 3σ/8，双线性采样） ----------------
// WGSL 版 blur 着色器使用相同的抽头布局与权重，保证两条路径结果一致。

const TAPS = 17;
const TAP_K = 8;

function gaussianWeights(sigma: number): { off: number; w: number }[] {
  const step = (3 * sigma) / TAP_K; // 最外抽头位于 ±3σ
  const out: { off: number; w: number }[] = [];
  let sum = 0;
  for (let k = -TAP_K; k <= TAP_K; k++) {
    const off = k * step;
    const w = Math.exp(-(off * off) / (2 * sigma * sigma));
    out.push({ off, w });
    sum += w;
  }
  for (const t of out) t.w /= sum;
  return out;
}

function bilinearPlane(src: Float32Array, w: number, h: number, x: number, y: number, ch: number, channels: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const xa = Math.min(w - 1, Math.max(0, x0));
  const xb = Math.min(w - 1, Math.max(0, x0 + 1));
  const ya = Math.min(h - 1, Math.max(0, y0));
  const yb = Math.min(h - 1, Math.max(0, y0 + 1));
  const i00 = (ya * w + xa) * channels + ch;
  const i10 = (ya * w + xb) * channels + ch;
  const i01 = (yb * w + xa) * channels + ch;
  const i11 = (yb * w + xb) * channels + ch;
  const v00 = src[i00], v10 = src[i10], v01 = src[i01], v11 = src[i11];
  return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
}

/** 单通道可分离高斯；src/dst 长度 w*h。17 抽头间距 3σ/8 + 双线性，与 WGSL blur 同式 */
export function blurGray(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0.02) return src.slice();
  const weights = gaussianWeights(sigma);
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let t = 0; t < weights.length; t++) {
        acc += weights[t].w * bilinearPlane(src, w, h, x + weights[t].off, y, 0, 1);
      }
      tmp[y * w + x] = acc;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let t = 0; t < weights.length; t++) {
        acc += weights[t].w * bilinearPlane(tmp, w, h, x, y + weights[t].off, 0, 1);
      }
      dst[y * w + x] = acc;
    }
  }
  return dst;
}

/** 三通道 RGB 可分离高斯（每通道独立，双线性） */
export function blurRGB(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0.02) return src.slice();
  const weights = gaussianWeights(sigma);
  const tmp = new Float32Array(w * h * 3);
  const dst = new Float32Array(w * h * 3);
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let t = 0; t < weights.length; t++) {
          acc += weights[t].w * bilinearPlane(src, w, h, x + weights[t].off, y, c, 3);
        }
        tmp[(y * w + x) * 3 + c] = acc;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let t = 0; t < weights.length; t++) {
          acc += weights[t].w * bilinearPlane(tmp, w, h, x, y + weights[t].off, c, 3);
        }
        dst[(y * w + x) * 3 + c] = acc;
      }
    }
  }
  return dst;
}

// ---------------- 平场图 ----------------

export function buildFlatField(w: number, h: number, cam: CameraParams): Float32Array {
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = ((x + 0.5) / w) * 2 - 1;
      const ny = ((y + 0.5) / h) * 2 - 1;
      const rad2 = nx * nx + ny * ny; // 中心 0，角隅 2
      const vignette = 1 - cam.vignetteAmt * rad2 * 0.5; // 角隅衰减 = vignetteAmt
      const prnu = 1 + cam.prnuAmt * (hash2(x, y, cam.seed ^ 0x9e37) - 0.5) * 2;
      g[y * w + x] = Math.max(0.35, vignette * prnu);
    }
  }
  return g;
}

// ---------------- 成像 ----------------

export interface CaptureInput {
  panel: PanelSpec;
  defects: DefectInstance[];
  cam: CameraParams;
  prep: PreprocessParams;
  grayCode: number;
  preset: ColorPreset;
  supersample?: number; // 每像素每维抽点数（默认 2 → 2x2）
}

export function captureCPU(input: CaptureInput): CpuFrame {
  const t0 = performance.now();
  const { panel, defects, cam, prep, grayCode, preset } = input;
  const w = cam.resX, h = cam.resY;
  const geom = cameraGeometry(panel, cam);
  const ss = input.supersample ?? 8;
  const analyticStripe = panel.arrangement === 'rgb-stripe';
  const halfPxMm = geom.mmPerPx / 2; // 相机像素方形脚印半宽
  const baseCodes = channelCodes(grayCode, preset);
  const rng = mulberry32(cam.seed ^ 0x51f15e);

  // 1) 面板场景渲染（亚像素 + 缺陷 + gamma）。
  //    RGB 条状：解析面积积分（精确像素孔径，无采样混叠噪声）；
  //    钻石排列：SS×SS 抽点积分。缺陷/固有不均为 mm 尺度平滑场，按像素中心求值一次。
  const sceneRGB = new Float32Array(w * h * 3);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const centerUx = (px + 0.5 - w / 2) * geom.mmPerPx;
      const centerUy = (py + 0.5 - h / 2) * geom.mmPerPx;
      const delta = defectCodeDelta(defects, centerUx, centerUy) + nativeCodeDelta(centerUx, centerUy, panel);
      const lin: [number, number, number] = [
        codeToLinear(baseCodes[0] + delta, panel.gamma),
        codeToLinear(baseCodes[1] + delta, panel.gamma),
        codeToLinear(baseCodes[2] + delta, panel.gamma),
      ];
      let r: number, g: number, b: number;
      if (analyticStripe) {
        [r, g, b] = integrateStripePixel(centerUx, centerUy, halfPxMm, panel, lin);
      } else {
        r = 0; g = 0; b = 0;
        for (let sy = 0; sy < ss; sy++) {
          for (let sx = 0; sx < ss; sx++) {
            const fracX = (px + (sx + 0.5) / ss - w / 2);
            const fracY = (py + (sy + 0.5) / ss - h / 2);
            const ux = fracX * geom.mmPerPx;
            const uy = fracY * geom.mmPerPx;
            const [er, eg, eb] = subpixelEmitLinear(ux, uy, panel, lin);
            r += er; g += eg; b += eb;
          }
        }
        const n = ss * ss;
        r /= n; g /= n; b /= n;
      }
      const idx = (py * w + px) * 3;
      sceneRGB[idx] = r;
      sceneRGB[idx + 1] = g;
      sceneRGB[idx + 2] = b;
    }
  }

  // 2) 镜头 PSF（对焦 + 镜头）
  const psfRGB = blurRGB(sceneRGB, w, h, geom.psfSigmaPx);

  // 3) 平场 + 曝光 + 噪声 → 相机原始图
  const flatG = buildFlatField(w, h, cam);
  const rawRGB = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const G = flatG[i];
    for (let c = 0; c < 3; c++) {
      const signal = psfRGB[i * 3 + c] * cam.exposureGain * G + DARK_LEVEL;
      const shot = Math.sqrt(Math.max(signal, 0)) * SHOT_NOISE_K;
      const noisy = signal + gaussian(rng) * (cam.noiseSigma + shot);
      rawRGB[i * 3 + c] = Math.min(1, Math.max(0, noisy));
    }
  }

  // 4) 预处理：平场校正（强度混合）+ 摩尔纹低通
  const corrRGB = new Float32Array(w * h * 3);
  const k = prep.ffcStrength;
  for (let i = 0; i < w * h; i++) {
    const G = flatG[i];
    for (let c = 0; c < 3; c++) {
      const raw = rawRGB[i * 3 + c];
      const corrected = (raw - DARK_LEVEL) / Math.max(G, 0.2);
      corrRGB[i * 3 + c] = raw * (1 - k) + corrected * k;
    }
  }
  const procRGB = prep.moireEnabled && prep.moireSigma > 0.02
    ? blurRGB(corrRGB, w, h, prep.moireSigma)
    : corrRGB;

  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] = luminance(procRGB[i * 3], procRGB[i * 3 + 1], procRGB[i * 3 + 2]);
  }

  return {
    width: w, height: h, geometry: geom,
    sceneRGB, rawRGB, procRGB, gray, flatG,
    captureMs: performance.now() - t0,
  };
}

// ---------------- 检测 ----------------

export interface DetectionOutput {
  components: DetectedComponent[];
  diff: Float32Array;
  bg: Float32Array;
  mask: Uint8Array;
  sigma: number;
  threshold: number;
  detectMs: number;
}

function robustSigma(diff: Float32Array): number {
  const n = diff.length;
  const stride = Math.max(1, Math.floor(n / 200000));
  const sample: number[] = [];
  for (let i = 0; i < n; i += stride) sample.push(Math.abs(diff[i]));
  sample.sort((a, b) => a - b);
  const med = sample[Math.floor(sample.length / 2)] ?? 0;
  return Math.max(med * 1.4826, 1e-4);
}

/** 两遍 Union-Find 8 连通域 */
function labelComponents(mask: Uint8Array, w: number, h: number): { labels: Int32Array; next: number; parent: Int32Array } {
  const n = w * h;
  const labels = new Int32Array(n);
  const parent: number[] = [0];
  let next = 1;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) { parent[r] = parent[parent[r]]; r = parent[r]; }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) { if (ra < rb) parent[rb] = ra; else parent[ra] = rb; }
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const neigh: number[] = [];
      if (y > 0) {
        if (labels[i - w]) neigh.push(labels[i - w]);
        if (x > 0 && labels[i - w - 1]) neigh.push(labels[i - w - 1]);
        if (x < w - 1 && labels[i - w + 1]) neigh.push(labels[i - w + 1]);
      }
      if (x > 0 && labels[i - 1]) neigh.push(labels[i - 1]);
      if (neigh.length === 0) {
        labels[i] = next; parent.push(next); next++;
      } else {
        let m = neigh[0];
        for (let q = 1; q < neigh.length; q++) if (neigh[q] < m) m = neigh[q];
        labels[i] = m;
        for (const l of neigh) if (l !== m) union(m, l);
      }
    }
  }
  // 扁平化
  for (let i = 0; i < n; i++) if (labels[i]) labels[i] = find(labels[i]);
  return { labels, next, parent: new Int32Array(parent) };
}

interface RawComp {
  root: number; area: number; sumD: number; peak: number; peakSign: number;
  minX: number; maxX: number; minY: number; maxY: number; cxSum: number; cySum: number;
}

export interface AnalyzeResult {
  components: DetectedComponent[];
  mask: Uint8Array;
  sigma: number;
  threshold: number;
  analyzeMs: number;
}

/** 差分图 → robust sigma → 阈值掩膜 → 连通域 → 合并 → 尺寸过滤。
 *  CPU 管线与 GPU 引擎读回 diff 后共用此函数（阈值/尺寸过滤在 CPU 侧完成）。 */
export function analyzeDiff(diff: Float32Array, w: number, h: number, params: DetectParams): AnalyzeResult {
  const t0 = performance.now();
  const n = w * h;
  const sigma = robustSigma(diff);
  const threshold = params.thresholdSigma * sigma;
  const mask = new Uint8Array(n); // 并集掩膜（供可视化）

  // 按极性分别分割：阈值 → 膨胀合并近邻碎片 → 连通域 → 原始像素统计。
  // 分极性处理可避免亮/暗邻近结构被膨胀合并成错误极性。
  const polarities: ('bright' | 'dark')[] =
    params.polarity === 'both' ? ['bright', 'dark'] : [params.polarity];
  const components: DetectedComponent[] = [];
  let cid = 1;
  for (const pol of polarities) {
    const bin = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const d = diff[i];
      const hit = pol === 'dark' ? d < -threshold : d > threshold;
      if (hit) { bin[i] = 1; mask[i] = 1; }
    }
    const labeled = params.mergeGapPx > 0 ? dilateMask(bin, w, h, Math.min(6, params.mergeGapPx)) : bin;
    const { labels } = labelComponents(labeled, w, h);
    const comps = new Map<number, RawComp>();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!bin[i]) continue; // 只统计原始阈值像素
        const lab = labels[i];
        if (!lab) continue;
        const d = diff[i];
        let c = comps.get(lab);
        if (!c) {
          c = { root: lab, area: 0, sumD: 0, peak: 0, peakSign: pol === 'bright' ? 1 : -1, minX: x, maxX: x, minY: y, maxY: y, cxSum: 0, cySum: 0 };
          comps.set(lab, c);
        }
        c.area++; c.sumD += d; c.cxSum += x; c.cySum += y;
        const ad = Math.abs(d);
        if (ad > c.peak) c.peak = ad;
        if (x < c.minX) c.minX = x; if (x > c.maxX) c.maxX = x;
        if (y < c.minY) c.minY = y; if (y > c.maxY) c.maxY = y;
      }
    }
    for (const c of comps.values()) {
      const area = c.area;
      if (area < params.minAreaPx) continue;
      const maxArea = params.maxAreaPx > 0 ? params.maxAreaPx : Infinity;
      if (area > maxArea) continue;
      const wPx = c.maxX - c.minX + 1;
      const hPx = c.maxY - c.minY + 1;
      const longSide = Math.max(wPx, hPx);
      if (params.minLengthPx > 0 && longSide < params.minLengthPx) continue;
      if (params.maxLengthPx > 0 && longSide > params.maxLengthPx) continue;
      components.push({
        id: cid++, x0: c.minX, y0: c.minY, x1: c.maxX, y1: c.maxY,
        cx: c.cxSum / area, cy: c.cySum / area, areaPx: area, wPx, hPx,
        meanDiff: c.sumD / area, peakDiff: c.peak, polarity: pol,
      });
    }
  }
  // 按面积降序编号无关紧要；按 y/x 排序便于展示
  components.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  components.forEach((c, i) => { c.id = i + 1; });
  return { components, mask, sigma, threshold, analyzeMs: performance.now() - t0 };
}

/** 二值掩膜方形膨胀（半径 r，可分离两遍 + 直接窗口），用于近邻碎片合并 */
function dilateMask(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice();
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let v = 0;
      const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
      for (let k = x0; k <= x1; k++) if (mask[row + k]) { v = 1; break; }
      tmp[row + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let k = y0; k <= y1; k++) if (tmp[k * w + x]) { v = 1; break; }
      out[y * w + x] = v;
    }
  }
  return out;
}

export function detectCPU(gray: Float32Array, w: number, h: number, params: DetectParams): DetectionOutput {
  const t0 = performance.now();
  const bg = blurGray(gray, w, h, params.bgSigma);
  const n = w * h;
  const rawDiff = new Float32Array(n);
  for (let i = 0; i < n; i++) rawDiff[i] = gray[i] - bg[i];
  // 阈值前差分平滑（匹配滤波），与 GPU smoothR32 pass 对应
  const diff = params.diffSmoothSigma > 0.02 ? blurGray(rawDiff, w, h, params.diffSmoothSigma) : rawDiff;
  const analyzed = analyzeDiff(diff, w, h, params);
  return { ...analyzed, diff, bg, detectMs: performance.now() - t0 };
}

/** 基于空间网格 + 并查集的同极性碎片合并（包围盒膨胀 gap 后相交），近线性复杂度 */
function mergeComponents(comps: RawComp[], gap: number): RawComp[][] {
  const n = comps.length;
  if (n === 0) return [];
  const parent = comps.map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
  const samePolarity = (a: RawComp, b: RawComp) => (a.sumD >= 0) === (b.sumD >= 0);

  if (gap > 0) {
    const cs = Math.max(1, gap + 1);
    const grid = new Map<number, number[]>();
    const key = (cx: number, cy: number) => cx * 100000 + cy; // 图像坐标 < 1e5
    for (let i = 0; i < n; i++) {
      const a = comps[i];
      const x0 = Math.floor((a.minX - gap) / cs), x1 = Math.floor((a.maxX + gap) / cs);
      const y0 = Math.floor((a.minY - gap) / cs), y1 = Math.floor((a.maxY + gap) / cs);
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const k = key(cx, cy);
          let list = grid.get(k);
          if (!list) { list = []; grid.set(k, list); }
          for (const j of list) {
            const b = comps[j];
            if (!samePolarity(a, b)) continue;
            const intersect =
              a.minX - gap <= b.maxX && a.maxX + gap >= b.minX &&
              a.minY - gap <= b.maxY && a.maxY + gap >= b.minY;
            if (intersect) union(i, j);
          }
          list.push(i);
        }
      }
    }
  }

  const groups = new Map<number, RawComp[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(comps[i]);
  }
  return [...groups.values()];
}
