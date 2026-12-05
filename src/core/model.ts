/**
 * 仿真数学模型(纯 TS, 无 DOM 依赖)。
 * CPU 后端直接使用; WGSL shader (src/gpu/shaders.ts) 按相同公式实现,
 * scripts/gpu-smoke.mjs 会做数值一致性校验。
 */
import type { PanelConfig, DefectSpec, ImagingParams, SemuParams, Polarity } from './types';

export const TAU = Math.PI * 2;

/** 相机/面板坐标仿射映射: camera 像素中心 u=x+0.5 -> 面板像素坐标 px = u*kx + ox */
export interface Mapping {
  kx: number; ky: number;
  ox: number; oy: number;
  fovWmm: number; fovHmm: number;
  psfSigma: number;
  flatVignette: number;
}

export function computeMapping(panel: PanelConfig, img: ImagingParams): Mapping {
  let fovWmm: number;
  let fovHmm: number;
  if (img.fitPanel) {
    fovWmm = panel.widthMm;
    fovHmm = panel.heightMm;
  } else {
    const sensorH = img.sensorWidthMm * (img.camH / img.camW);
    const mag = img.focalMm / Math.max(img.workingDistanceMm - img.focalMm, 1);
    fovWmm = img.sensorWidthMm / mag;
    fovHmm = sensorH / mag;
  }
  const kx = (fovWmm / img.camW) * (panel.resW / panel.widthMm);
  const ky = (fovHmm / img.camH) * (panel.resH / panel.heightMm);
  const ox = -((fovWmm - panel.widthMm) / 2) * (panel.resW / panel.widthMm);
  const oy = -((fovHmm - panel.heightMm) / 2) * (panel.resH / panel.heightMm);

  // PSF: 镜头残余 + 衍射 + 离焦(均换算到相机像素 sigma)
  const pitchMm = img.sensorWidthMm / img.camW;
  const sigmaDiff = (2.44 * 0.00055 * img.apertureF) / pitchMm / 2.2;
  const sigmaDefocus = Math.pow(img.focus / 100, 1.6) * 4.0;
  const psfSigma = Math.sqrt(img.lensBaseSigma ** 2 + sigmaDiff ** 2 + sigmaDefocus ** 2);

  // 广角/大光圈渐晕更强
  const flatVignette = 0.06 + 0.05 * (img.apertureF <= 2.0 ? 1 : img.apertureF >= 8 ? 0.35 : 0.7);

  return { kx, ky, ox, oy, fovWmm, fovHmm, psfSigma, flatVignette };
}

export function camToPanelX(m: Mapping, camXCenter: number): number {
  return camXCenter * m.kx + m.ox;
}
export function camToPanelY(m: Mapping, camYCenter: number): number {
  return camYCenter * m.ky + m.oy;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * 子像素布局采样: 返回当前面板坐标处 R/G/B 子像素的开口权重(未归一化)。
 * 条状: 每面板像素 3 个竖向子像素; 钻石: 45° 旋转晶格, G 占一半, R/B 交替。
 */
export function subpixelWeights(panel: PanelConfig, px: number, py: number): [number, number, number] {
  const ff = panel.fillFactor;
  if (panel.layout === 'rgb-stripe') {
    const sx = px * 3.0;                 // 子像素序号坐标
    const i = Math.floor(sx);
    const frac = sx - i;
    const ch = ((i % 3) + 3) % 3;       // 0 R, 1 G, 2 B
    const d = Math.abs(frac - 0.5);
    const half = ff / 2;                 // 开口半宽(子像素单位)
    const w = 1 - smoothstep(half - 0.05, half + 0.05, d);
    const w3: [number, number, number] = [0, 0, 0];
    w3[ch] = w;
    return w3;
  }
  // diamond / Pentile: 旋转晶格
  const dp = panel.diamondPitch;
  const a = (px + py) / Math.SQRT2;
  const b = (px - py) / Math.SQRT2;
  const gi = Math.round(a / dp);
  const gj = Math.round(b / dp);
  const ca = gi * dp;
  const cb = gj * dp;
  const dist = Math.hypot(a - ca, b - cb); // 面板像素单位(旋转正交)
  const r = (dp * ff) / 2;
  const w = 1 - smoothstep(r * 0.82, r * 1.18, dist);
  const parity = ((gi + gj) % 2 + 2) % 2;
  const w3: [number, number, number] = [0, 0, 0];
  if (parity === 0) {
    w3[1] = w;                          // G
  } else {
    const rb = ((gi - gj) % 2 + 2) % 2;
    w3[rb === 0 ? 0 : 2] = w;           // R / B
  }
  return w3;
}

/** 缺陷在面板坐标处的形状权重 0..1 */
export function defectShape(d: DefectSpec, px: number, py: number): number {
  const dx = px - d.cx;
  const dy = py - d.cy;
  const ang = (d.angleDeg * Math.PI) / 180;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const lx = dx * ca + dy * sa;         // 旋转到缺陷局部坐标
  const ly = -dx * sa + dy * ca;
  const soft = d.softness;

  if (d.type === 'point') {
    const r2 = (lx / d.sizeX) ** 2 + (ly / d.sizeY) ** 2;
    // softness 越高越接近平顶(柔边), 越低越接近高斯
    const p = 1 + soft * 1.5;
    return Math.exp(-0.5 * Math.pow(r2, p / 2));
  }
  if (d.type === 'line') {
    const across = Math.exp(-0.5 * (ly / Math.max(d.sizeY, 0.4)) ** 2);
    const hl = d.sizeX / 2;
    const t = Math.abs(lx) / hl;
    const along = 1 - smoothstep(1 - soft * 0.55, 1 + soft * 0.9, t);
    return across * along;
  }
  // block: 柔边圆角块
  const ax = Math.max(d.sizeX / 2, 0.5);
  const ay = Math.max(d.sizeY / 2, 0.5);
  const q = Math.max(Math.abs(lx) / ax, Math.abs(ly) / ay);
  return 1 - smoothstep(1 - soft * 0.6, 1 + soft * 0.9, q);
}

/** 参考灰阶 refGray 处, 对比度 contrast 对应的 code 域偏移量(码值) */
export function codeDeltaForContrast(contrast: number, refGray: number, gamma: number): number {
  return refGray * (Math.pow(1 + contrast, 1 / gamma) - 1);
}

/** 单个缺陷在面板坐标处引起的 code 偏移(带极性) */
export function defectCodeDelta(d: DefectSpec, px: number, py: number, refGray: number, gamma: number): number {
  const dc = codeDeltaForContrast(d.contrast, refGray, gamma);
  const sign = d.polarity === 'bright' ? 1 : -1;
  return sign * dc * defectShape(d, px, py);
}

/** 灰阶 -> 线性亮度(归一化) */
export function grayToLinear(gray: number, gamma: number): number {
  return Math.pow(Math.min(255, Math.max(0, gray)) / 255, gamma);
}

export function polaritySign(p: Polarity): number {
  return p === 'bright' ? 1 : -1;
}

/**
 * 灰阶对比度增益(相对域经验曲线): 低灰阶下固定驱动/亮度不均匀表现为更大的相对调制。
 * 128 灰阶为参考(=1), 向低灰阶增强、高灰阶减弱, 带钳制。
 * SEMU 页使用更完整的 gamma+Barten 物理模型。
 */
export function grayContrastGain(gray: number): number {
  return Math.min(3.5, Math.max(0.6, Math.pow(128 / Math.max(gray, 1), 0.7)));
}

/**
 * 成像/检测域缺陷的加性绝对振幅(归一化 V 单位)。
 * 以参考灰阶 128(vRef=0.502)处的相对对比度 = contrast 标定:
 *   dv_ref = contrast * vRef;
 * 低灰阶下固定驱动偏差的绝对码值近似不变, 用 grayAbs 温和补偿暗基线。
 * 这样在绝对差分阈值下各灰阶缺陷峰都高于噪声, 而相对对比度在低灰阶显著增大。
 */
export function defectAbsoluteAmplitude(d: DefectSpec, gray: number): number {
  const vRef = 128 / 255;
  const grayAbs = Math.min(2.2, Math.max(0.8, Math.pow(128 / Math.max(gray, 1), 0.35)));
  return d.contrast * vRef * grayAbs;
}

/** 整数哈希 -> [0,1)(WGSL 中用同样的位运算实现) */
export function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 由哈希生成的确定性标准正态(Box-Muller), 供 CPU 与 WGSL 对齐噪声 */
export function hashGaussian(x: number, y: number, seed: number): number {
  const u1 = Math.max(1e-6, hash2(x, y, seed));
  const u2 = hash2(x, y, (seed ^ 0x9e3779b9) | 0);
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(TAU * u2);
}

/* ---------------- SEMU 感知可见度 (Barten CSF 标定) ---------------- */

export interface SemuResult {
  semu: number;          // >=1 预测人眼可见
  deltaL: number;         // 该灰阶下中心相对亮度对比 ΔL/L
  csf: number;           // 对比度敏感函数值
  freqCpd: number;       // 主导空间频率 cycles/degree
  angularDeg: number;    // 角尺寸
  luminanceCdM2: number;
  visible: boolean;
}

/**
 * SEMU 风格可见度: 把缺陷的真实 luminance Weber 对比代入 Barten 对比度敏感函数,
 * SEMU = δL * CSF; 标定为 JND(SEMU≈1)。低灰阶下 code 域缺陷的 δL 经 gamma 放大,
 * 因而 SEMU 升高 —— 与产线"低灰阶 Mura 更明显"一致。
 */
export function computeSemu(
  panel: PanelConfig,
  d: DefectSpec,
  gray: number,
  semu: SemuParams,
  colorLumaFactor = 1,
): SemuResult {
  const gamma = panel.gamma;
  const dc = codeDeltaForContrast(d.contrast, semu.refGray, gamma);
  const sign = d.polarity === 'bright' ? 1 : -1;
  const g0 = Math.min(255, Math.max(0, gray));
  const g1 = Math.min(255, Math.max(0, gray + sign * dc));
  const L0 = grayToLinear(g0, gamma);
  const L1 = grayToLinear(g1, gamma);
  const deltaL = Math.abs(L1 - L0) / Math.max(L0, 1e-6);

  const pitchMm = panel.widthMm / panel.resW;
  let areaMm2: number;
  if (d.type === 'point') {
    areaMm2 = 4 * Math.PI * d.sizeX * d.sizeY * pitchMm * pitchMm;
  } else if (d.type === 'line') {
    areaMm2 = d.sizeX * d.sizeY * pitchMm * pitchMm;
  } else {
    areaMm2 = d.sizeX * d.sizeY * pitchMm * pitchMm * (0.6 + 0.4 * d.softness);
  }
  const dEqMm = 2 * Math.sqrt(areaMm2 / Math.PI);
  const angularDeg = (dEqMm / semu.viewingDistanceMm * 180) / Math.PI;
  const freqCpd = 1 / Math.max(angularDeg * 2, 1e-3); // 斑块基频 ≈ 1/(2θ)

  const luminance = panel.maxBrightness * L0 * colorLumaFactor;
  const L = Math.max(luminance, 0.5);
  const f = freqCpd;
  const w = Math.max(angularDeg, 0.05);
  const adapt = Math.pow(1 + 100 / L, 0.4);
  const csf = (540 * Math.exp(-0.0016 * f * f * adapt)) /
    Math.sqrt(1 + 12 / (w * w * f * f) + 0.06 * f * f);

  const semuVal = semu.calibK * deltaL * csf;
  return { semu: semuVal, deltaL, csf, freqCpd: f, angularDeg, luminanceCdM2: luminance, visible: semuVal >= 1 };
}

/** 色偏预设 -> Rec.709 亮度系数(用于 SEMU 适应亮度微调) */
export function colorLumaFactor(img: ImagingParams): number {
  return 0.2126 * img.colorR + 0.7152 * img.colorG + 0.0722 * img.colorB;
}

export const COLOR_PRESETS: { name: string; r: number; g: number; b: number; desc: string }[] = [
  { name: '标准 D65', r: 1, g: 1, b: 1, desc: '白点 6500K' },
  { name: '偏暖 6500→5500K', r: 1.07, g: 1.0, b: 0.9, desc: 'R 增益 +7%, B -10%' },
  { name: '偏冷 6500→8000K', r: 0.92, g: 1.0, b: 1.08, desc: 'B 增益 +8%, R -8%' },
  { name: '品红偏', r: 1.05, g: 0.93, b: 1.05, desc: 'G 压低, R/B 抬升' },
  { name: '绿偏(OLED 老化)', r: 0.97, g: 1.08, b: 0.95, desc: 'G 通道偏高' },
];
