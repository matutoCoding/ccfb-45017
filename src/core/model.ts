// ============================================================
// 仿真数学核心：随机数、坐标映射、gamma、亚像素结构、缺陷场、SEMU
// 本文件是 CPU 参考管线与 WGSL 着色器的“语义真相源”，
// 两边的公式必须保持一致（见 src/gpu/shaders.ts 中的对应实现）。
// ============================================================
import type {
  CameraParams, ColorPreset, DefectInstance, PanelSpec, SemuResult,
} from './types';

// ---------------- 随机数 ----------------

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 二维整数哈希 → [0,1)，WGSL 中用相同的整数混合实现 */
export function hash2(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 标准正态采样（Box-Muller） */
export function gaussian(rng: () => number): number {
  const u = Math.max(rng(), 1e-12);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ---------------- 灰度 / 亮度 ----------------

/** 8bit 驱动码 → 归一化线性亮度 */
export function codeToLinear(code: number, gamma: number): number {
  const c = Math.min(255, Math.max(0, code));
  return Math.pow(c / 255, gamma);
}

export function linearToCode(l: number, gamma: number): number {
  return Math.round(255 * Math.pow(Math.min(1, Math.max(0, l)), 1 / gamma));
}

export function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// ---------------- 相机几何 ----------------

export interface CameraGeometry {
  /** 仿真使用的 mm/相机像素（含构图边距） */
  mmPerPx: number;
  /** 镜头光学本身的 mm/像素（不含边距系数） */
  opticalMmPerPx: number;
  coverageWMm: number;
  coverageHMm: number;
  magnification: number;
  /** 综合 PSF sigma（相机像素） */
  psfSigmaPx: number;
}

export function cameraGeometry(panel: PanelSpec, cam: CameraParams): CameraGeometry {
  const pitchMm = cam.sensorPitchUm / 1000;
  const magnification = cam.focalMm / Math.max(1, cam.distanceMm - cam.focalMm);
  const opticalMmPerPx = pitchMm / magnification; // = pitchMm*(D-f)/f
  const mmPerPx = opticalMmPerPx * cam.frameMargin;
  return {
    mmPerPx,
    opticalMmPerPx,
    coverageWMm: cam.resX * mmPerPx,
    coverageHMm: cam.resY * mmPerPx,
    magnification,
    psfSigmaPx: Math.sqrt(cam.focusSigmaPx * cam.focusSigmaPx + cam.lensSigmaPx * cam.lensSigmaPx),
  };
}

/** 让相机在给定分辨率/镜头下刚好以 frameMargin 构图容纳面板，反推拍摄距离 */
export function autoDistanceMm(panel: PanelSpec, cam: Pick<CameraParams, 'resX' | 'resY' | 'sensorPitchUm' | 'focalMm' | 'frameMargin'>): number {
  const pitchMm = cam.sensorPitchUm / 1000;
  const fitMmPerPx = Math.max(panel.widthMm / cam.resX, panel.heightMm / cam.resY) * cam.frameMargin;
  // opticalMmPerPx = pitch*(D-f)/f = fitMmPerPx / frameMargin? 这里 cam.frameMargin 已含在目标里：
  const optical = fitMmPerPx / cam.frameMargin;
  const d = cam.focalMm * (optical / pitchMm + 1);
  return Math.round(d);
}

export const CAMERA_RES_PRESETS = [
  { id: '720p', label: '1280 × 720', resX: 1280, resY: 720, sensorPitchUm: 5.175 },
  { id: '1080p', label: '1920 × 1080', resX: 1920, resY: 1080, sensorPitchUm: 3.45 },
  { id: '2k', label: '2560 × 1440', resX: 2560, resY: 1440, sensorPitchUm: 3.0 },
  { id: '4k', label: '3840 × 2160', resX: 3840, resY: 2160, sensorPitchUm: 1.725 },
] as const;

export function makeCameraParams(presetId = '1080p', seed = 45017): CameraParams {
  const p = CAMERA_RES_PRESETS.find((q) => q.id === presetId) ?? CAMERA_RES_PRESETS[1];
  const base: CameraParams = {
    resX: p.resX, resY: p.resY, sensorPitchUm: p.sensorPitchUm,
    focalMm: 35, distanceMm: 3290, frameMargin: 1.04,
    focusSigmaPx: 0.35, lensSigmaPx: 0.45,
    exposureGain: 1.0, noiseSigma: 0.0032, prnuAmt: 0.018, vignetteAmt: 0.07,
    seed,
  };
  // 用默认 27" 4K 面板反推距离，保证初始构图正确
  const defaultPanel = DEFAULT_PANEL();
  base.distanceMm = autoDistanceMm(defaultPanel, base);
  return base;
}

// ---------------- 内置面板 ----------------

export function DEFAULT_PANEL(): PanelSpec {
  const now = 1799000000000;
  return {
    id: 'panel-27-4k-stripe',
    name: '27″ 4K RGB 条状 OLED（量产基准）',
    widthMm: 597.9, heightMm: 336.2,
    resX: 3840, resY: 2160,
    arrangement: 'rgb-stripe',
    subPitchXFrac: 1 / 3, subPitchYFrac: 1.0,
    fill: 0.86, diamondPhase: 0,
    gamma: 2.2, peakLum: 280,
    nativeUneven: 2.2,
    builtin: true, createdAt: now,
  };
}

export function DIAMOND_PANEL(): PanelSpec {
  const now = 1799000000001;
  return {
    id: 'panel-6-7-diamond',
    name: '6.7″ 钻石排列 OLED（手机屏）',
    widthMm: 70.6, heightMm: 157.2,
    resX: 1260, resY: 2800,
    arrangement: 'diamond',
    subPitchXFrac: 0.5, subPitchYFrac: 0.5,
    fill: 0.8, diamondPhase: 0,
    gamma: 2.15, peakLum: 420,
    nativeUneven: 1.6,
    builtin: true, createdAt: now,
  };
}

// ---------------- 色偏 / 灰阶 → 通道驱动码 ----------------

export function channelCodes(grayCode: number, preset: ColorPreset): [number, number, number] {
  return [
    Math.min(255, Math.max(0, Math.round(grayCode * preset.gain[0] + preset.offsetCode[0]))),
    Math.min(255, Math.max(0, Math.round(grayCode * preset.gain[1] + preset.offsetCode[1]))),
    Math.min(255, Math.max(0, Math.round(grayCode * preset.gain[2] + preset.offsetCode[2]))),
  ];
}

// ---------------- 面板固有低频不均（非真值背景） ----------------
// 归一化面板坐标 nx=(ux+W/2)/W ∈[0,1], ny 同理；公式需与 WGSL nativeCodeDelta 一致。

export function nativeCodeDelta(uxMm: number, uyMm: number, panel: PanelSpec): number {
  if (panel.nativeUneven <= 0) return 0;
  const nx = (uxMm + panel.widthMm / 2) / panel.widthMm;
  const ny = (uyMm + panel.heightMm / 2) / panel.heightMm;
  const g = (cx: number, cy: number, sx: number, sy: number, amp: number) =>
    amp * Math.exp(-(((nx - cx) ** 2) / (2 * sx * sx) + ((ny - cy) ** 2) / (2 * sy * sy)));
  const v =
    g(0.30, 0.32, 0.22, 0.30, 1.0) +
    g(0.72, 0.68, 0.20, 0.26, -0.75) +
    g(0.52, 0.50, 0.42, 0.42, 0.55) +
    g(0.18, 0.82, 0.16, 0.18, -0.45);
  return panel.nativeUneven * v;
}

// ---------------- 缺陷场 ----------------

function rotateLocal(dx: number, dy: number, angleRad: number): [number, number] {
  const c = Math.cos(angleRad), s = Math.sin(angleRad);
  // 缺陷长轴沿局部 x；angleDeg 为相对水平顺时针（图像坐标 y 向下）
  return [dx * c + dy * s, -dx * s + dy * c];
}

/** 单个缺陷在面板坐标处的轮廓值 0..1（峰值 1）。WGSL 中逐缺陷同式。 */
export function defectProfileAt(d: DefectInstance, uxMm: number, uyMm: number): number {
  const dx = uxMm - d.cxMm;
  const dy = uyMm - d.cyMm;
  const [lx, ly] = rotateLocal(dx, dy, (d.angleDeg * Math.PI) / 180);
  const w0 = Math.max(1e-6, d.wMm / 2);
  const h0 = Math.max(1e-6, d.hMm / 2);
  if (d.kind === 'point') {
    const r2 = (lx * lx + ly * ly) / (w0 * w0);
    return d.shape === 'flat' ? Math.exp(-r2 * r2) : Math.exp(-r2);
  }
  if (d.kind === 'line') {
    const rx = lx / w0, ry = ly / h0;
    const along = d.shape === 'flat'
      ? Math.exp(-Math.pow(Math.abs(rx), 6))
      : Math.exp(-rx * rx);
    const across = Math.exp(-ry * ry);
    return along * across;
  }
  // block
  const bx = lx / w0, by = ly / h0;
  if (d.shape === 'flat') {
    return Math.exp(-Math.pow(Math.abs(bx), 6) - Math.pow(Math.abs(by), 6));
  }
  return Math.exp(-bx * bx - by * by);
}

/** 所有真值缺陷叠加的驱动码偏移 */
export function defectCodeDelta(defects: DefectInstance[], uxMm: number, uyMm: number): number {
  let sum = 0;
  for (let i = 0; i < defects.length; i++) {
    sum += defects[i].ampCode * defectProfileAt(defects[i], uxMm, uyMm);
  }
  return sum;
}

// ---------------- 亚像素结构采样 ----------------

/**
 * 在面板物理坐标 (ux,uy)（相对中心，y 向下）处，按亚像素排列返回
 * 三个通道的【线性发光】（已含子像素掩膜）。
 * lin 为该像素基础驱动码经 gamma 映射后的三通道线性值（调用方每像素算一次）。
 */
export function subpixelEmitLinear(
  uxMm: number, uyMm: number, panel: PanelSpec,
  lin: [number, number, number],
): [number, number, number] {
  const p = panel.widthMm / panel.resX; // 逻辑像素节距 mm
  const q = panel.heightMm / panel.resY;
  const lx = (uxMm + panel.widthMm / 2) / p;
  const ly = (uyMm + panel.heightMm / 2) / q;

  if (panel.arrangement === 'rgb-stripe') {
    const sx = panel.subPitchXFrac; // 1/3
    const sy = panel.subPitchYFrac; // 1
    const sc = lx / sx;
    const ci = Math.floor(sc);
    const fx = sc - ci;                 // 子像素节距内位置 0..1，中心 0.5
    const fy = ly - Math.floor(ly);     // 逻辑行内位置
    const dx = fx - 0.5;
    const dy = fy - 0.5;
    const insideX = Math.abs(dx) <= panel.fill * 0.5;
    const insideY = Math.abs(dy) <= sy * panel.fill * 0.5;
    if (insideX && insideY) {
      const ch = ((ci % 3) + 3) % 3; // 0=R 1=G 2=B，RGB 条状顺序
      const out: [number, number, number] = [0, 0, 0];
      out[ch] = lin[ch];
      return out;
    }
    return [0, 0, 0];
  }

  // diamond：错位菱形子像素晶格，颜色序列 G-R-G-B 沿行循环、奇数行错位半格并换相
  const sx = panel.subPitchXFrac; // 0.5
  const sy = panel.subPitchYFrac;  // 0.5
  const r = Math.floor(ly / sy);
  const fy = ly / sy - r;
  const rowOffset = ((r % 2 === 0) ? 0 : sx * 0.5) + panel.diamondPhase;
  const cc = (lx - rowOffset) / sx;
  const ci = Math.floor(cc);
  const fx = cc - ci;
  const dx = fx - 0.5;
  const dy = fy - 0.5;
  const rhombus = Math.abs(dx) / (panel.fill * 0.5) + Math.abs(dy) / (panel.fill * 0.5);
  if (rhombus <= 1) {
    // 颜色槽位：每行 [G,R,G,B]，奇数行相位 +2
    const slot = (((ci + (r % 2) * 2) % 4) + 4) % 4;
    const ch = slot === 0 || slot === 2 ? 1 : slot === 1 ? 0 : 2;
    const out: [number, number, number] = [0, 0, 0];
    out[ch] = lin[ch];
    return out;
  }
  return [0, 0, 0];
}

/**
 * 一维周期发光带在查询区间 [a,b]（面板顶/左缘坐标）内的总重叠长度。
 * 每个周期 period 内有一条带宽 bandWidth、中心位于 centerFrac*period 的发光带。
 * 用于 RGB 条状排列下相机像素脚印的解析面积积分（与 WGSL 同名函数同式）。
 */
export function periodicBandOverlap(a: number, b: number, period: number, bandWidth: number, centerFrac: number): number {
  if (b <= a || period <= 0) return 0;
  const k0 = Math.floor(a / period) - 1;
  const k1 = Math.floor(b / period) + 1;
  let total = 0;
  for (let k = k0; k <= k1; k++) {
    const center = k * period + centerFrac * period;
    const lo = center - bandWidth / 2;
    const hi = center + bandWidth / 2;
    const ov = Math.min(b, hi) - Math.max(a, lo);
    if (ov > 0) total += ov;
  }
  return total;
}

/**
 * RGB 条状排列：对一个方形相机像素脚印（中心 centerUx/Uy，半宽 halfMm=mmPerPx/2）
 * 做精确亚像素面积积分，返回该像素的三通道平均线性亮度。
 * lin 为像素中心处（含缺陷码偏移）经 gamma 映射的通道线性值。
 */
export function integrateStripePixel(
  centerUx: number, centerUy: number, halfMm: number, panel: PanelSpec,
  lin: [number, number, number],
): [number, number, number] {
  const p = panel.widthMm / panel.resX; // 逻辑像素节距 mm
  const q = panel.heightMm / panel.resY;
  const pSub = p * panel.subPitchXFrac; // 子像素水平节距（条状 = p/3）
  const t0 = centerUx + panel.widthMm / 2 - halfMm;
  const t1 = centerUx + panel.widthMm / 2 + halfMm;
  const s0 = centerUy + panel.heightMm / 2 - halfMm;
  const s1 = centerUy + panel.heightMm / 2 + halfMm;
  // 竖直方向：每逻辑行一条发光带，周期 q，带宽 fill*subPitchYFrac*q，中心 0.5
  const yOverlap = periodicBandOverlap(s0, s1, q, panel.fill * panel.subPitchYFrac * q, 0.5);
  const footprintArea = 4 * halfMm * halfMm;
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    // 通道 c 的子像素列每 3 个出现一次：周期 p，带中心在周期内 (c+0.5)/3，带宽 fill*pSub
    const xOverlap = periodicBandOverlap(t0, t1, p, panel.fill * pSub, (c + 0.5) / 3);
    out[c] = lin[c] * ((xOverlap * yOverlap) / footprintArea);
  }
  return out;
}

/** 兼容入口：传入驱动码，内部做 gamma 映射后采样（面板预览用） */
export function subpixelEmit(
  uxMm: number, uyMm: number, panel: PanelSpec,
  codes: [number, number, number],
): [number, number, number] {
  return subpixelEmitLinear(uxMm, uyMm, panel, [
    codeToLinear(codes[0], panel.gamma),
    codeToLinear(codes[1], panel.gamma),
    codeToLinear(codes[2], panel.gamma),
  ]);
}

/** 面板页面用：渲染一小块亚像素结构预览到 ImageData（放大观察） */
export function renderSubpixelPreview(
  ctx: CanvasRenderingContext2D,
  panel: PanelSpec,
  baseCode: number,
  preset: ColorPreset,
  cssW: number, cssH: number,
  logicalCols: number, logicalRows: number,
): void {
  const img = ctx.createImageData(cssW, cssH);
  const base = channelCodes(baseCode, preset);
  // 每个逻辑像素对应 cssW/logicalCols 个设备像素；逐设备像素采样亚像素
  for (let y = 0; y < cssH; y++) {
    const lyLogical = (y / cssH) * logicalRows;
    const uy = (lyLogical - logicalRows / 2) * (panel.heightMm / panel.resY);
    for (let x = 0; x < cssW; x++) {
      const lxLogical = (x / cssW) * logicalCols;
      const ux = (lxLogical - logicalCols / 2) * (panel.widthMm / panel.resX);
      const [r, g, b] = subpixelEmit(ux, uy, panel, base);
      // 线性 → sRGB 显示
      const enc = (v: number) => Math.round(255 * Math.pow(Math.min(1, v), 1 / 2.2));
      const idx = (y * cssW + x) * 4;
      img.data[idx] = enc(r);
      img.data[idx + 1] = enc(g);
      img.data[idx + 2] = enc(b);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// ---------------- SEMU ----------------

export const SEMU_JND_K = 0.008; // C_JND = K / sqrt(S)，对比度为小数，S 单位 mm²

/** 计算单个真值缺陷的 SEMU 人眼可见度 */
export function evaluateSemu(
  def: DefectInstance,
  grayCode: number,
  preset: ColorPreset,
  panel: PanelSpec,
  detectorFound: boolean,
  eyeThreshold = 1.0,
): SemuResult {
  const base = channelCodes(grayCode, preset);
  const bgLum = luminance(
    codeToLinear(base[0], panel.gamma),
    codeToLinear(base[1], panel.gamma),
    codeToLinear(base[2], panel.gamma),
  );
  // 缺陷码偏移对三通道同幅叠加
  const defectCodes: [number, number, number] = [
    Math.min(255, Math.max(0, base[0] + def.ampCode)),
    Math.min(255, Math.max(0, base[1] + def.ampCode)),
    Math.min(255, Math.max(0, base[2] + def.ampCode)),
  ];
  const defectLum = luminance(
    codeToLinear(defectCodes[0], panel.gamma),
    codeToLinear(defectCodes[1], panel.gamma),
    codeToLinear(defectCodes[2], panel.gamma),
  );
  const weber = bgLum > 1e-6 ? Math.abs(defectLum - bgLum) / bgLum : 0;
  const semu = (weber * Math.sqrt(Math.max(def.areaMm2, 1e-6))) / SEMU_JND_K;
  const humanVisible = semu >= eyeThreshold;
  return {
    truthId: def.id,
    bgLum, defectLum, weberContrast: weber,
    areaMm2: def.areaMm2,
    semu,
    humanVisible,
    detectorFound,
    agreement: humanVisible === detectorFound,
  };
}

/** SEMU → 中文可见等级 */
export function semuLevel(semu: number): { label: string; color: string } {
  if (semu >= 5) return { label: '非常明显', color: '#ef4444' };
  if (semu >= 1) return { label: '人眼可见(JND+)', color: '#f59e0b' };
  if (semu >= 0.5) return { label: '临界', color: '#eab308' };
  return { label: '低于JND', color: '#38bdf8' };
}
