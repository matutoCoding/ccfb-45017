/**
 * CPU 参考后端(v3 成像模型):
 *  码域相机信号 V∈[0,1](近似 8-bit ISP 输出)
 *  基线 v0=gray/255; 缺陷为带灰阶增益的相对调制(低灰阶更明显);
 *  子像素/摩尔纹以解析拍频层表示(面板页另有真实子像素布局预览);
 *  平场增益 -> 噪声 -> 平场校正 -> 摩尔纹低通 -> 金字塔差分检测。
 * WGSL 后端(shaders.ts)按同一公式实现, gpu-smoke 做一致性校验。
 */
import type { Trial } from './types';
import { Rng } from './rng';
import {
  computeMapping, defectShape, defectAbsoluteAmplitude, hashGaussian, TAU, type Mapping,
} from './model';import { computeResiduals } from './detect';
import type { Backend, ImagingOutput } from './backend';

export function gaussianKernel(sigma: number, maxR: number): { k: Float32Array; R: number } {
  const R = Math.max(1, Math.min(maxR, Math.ceil(3 * sigma)));
  const k = new Float32Array(2 * R + 1);
  let s = 0;
  for (let i = -R; i <= R; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + R] = v; s += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return { k, R };
}

/** 单通道可分离高斯(边缘钳制) */
export function blurPlanar(src: Float32Array, W: number, H: number, k: Float32Array, R: number): Float32Array {
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let t = -R; t <= R; t++) {
        const xx = Math.min(W - 1, Math.max(0, x + t));
        s += src[row + xx] * k[t + R];
      }
      tmp[row + x] = s;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let t = -R; t <= R; t++) {
        const yy = Math.min(H - 1, Math.max(0, y + t));
        s += tmp[yy * W + x] * k[t + R];
      }
      out[y * W + x] = s;
    }
  }
  return out;
}

/** 平场增益图: 镜头渐晕 + 低频传感器增益波动 + 逐像素 PRNU(哈希, 确定性) */
export function buildFlat(W: number, H: number, m: Mapping, seed: number): Float32Array {
  const rng = new Rng((seed ^ 0x51a7) >>> 0);
  const waves = [];
  for (let i = 0; i < 3; i++) {
    waves.push({
      fx: rng.range(1, 4), fy: rng.range(1, 4),
      px: rng.next() * TAU, py: rng.next() * TAU,
      a: rng.range(0.006, 0.018),
    });
  }
  const flat = new Float32Array(W * H);
  let sum = 0;
  for (let y = 0; y < H; y++) {
    const ny = (y / (H - 1)) * 2 - 1;
    for (let x = 0; x < W; x++) {
      const nx = (x / (W - 1)) * 2 - 1;
      const r = Math.min(1, Math.hypot(nx, ny) / Math.SQRT2);
      const vig = 1 - m.flatVignette * Math.pow(r, 2.2);
      let lf = 1;
      for (const wv of waves) {
        lf += wv.a * Math.sin(TAU * wv.fx * (x / W) + wv.px) * Math.cos(TAU * wv.fy * (y / H) + wv.py);
      }
      const prnu = 1 + (hashGaussian(x, y, seed + 101) * 0.5) * 0.024;
      const v = vig * lf * prnu;
      flat[y * W + x] = v;
      sum += v;
    }
  }
  const mean = sum / (W * H);
  for (let i = 0; i < flat.length; i++) flat[i] /= mean;
  return flat;
}

/**
 * 摩尔纹/子像素残余纹理层(解析, 均值≈0):
 * 频率取 Nyquist 以下的细纹理(0.3~0.45 cy/px), 可被去摩尔纹低通有效抑制;
 * 钻石排列更强, 离焦/PSF 越大越弱。WGSL 按同式实现。
 */
export function moireLayer(panel: Trial['panel'], m: Mapping, x: number, y: number): number {
  const u = x + 0.5;
  const v = y + 0.5;
  const focusGate = Math.max(0.15, 1 - 0.7 * Math.min(1, m.psfSigma / 2.2));
  const layoutAmp = panel.layout === 'diamond' ? 1.0 : 0.5;
  const gate = focusGate * layoutAmp;
  const a = Math.sin(TAU * (0.42 * u + 0.05 * v) + 0.3);
  const b = Math.sin(TAU * (-0.04 * u + 0.36 * v) + 1.7);
  return gate * (0.6 * a + 0.4 * b);
}

/** 摩尔纹去除: 高斯低通与原图按强度混合 */
export function demoire(src: Float32Array, W: number, H: number, strength: number): Float32Array {
  if (strength <= 0.01) return src.slice();
  const sigma = 0.4 + strength * 1.05;
  const { k, R } = gaussianKernel(sigma, 5);
  const low = blurPlanar(src, W, H, k, R);
  const kMix = Math.min(1, strength) * 0.82;
  const out = new Float32Array(W * H);
  for (let i = 0; i < src.length; i++) out[i] = src[i] * (1 - kMix) + low[i] * kMix;
  return out;
}

export const MOIRE_AMPLITUDE = 0.05;

export function captureCpu(trial: Trial): ImagingOutput {
  const tStart = performance.now();
  const { panel, defects, gray, imaging: img } = trial;
  const W = img.camW;
  const H = img.camH;
  const m = computeMapping(panel, img);
  const flat = buildFlat(W, H, m, img.seed);
  const v0 = gray / 255;
  const colorLuma = 0.2126 * img.colorR + 0.7152 * img.colorG + 0.0722 * img.colorB;

  // 缺陷面板坐标包围盒(快速跳过)
  const db = defects.map((d) => ({
    d,
    x0: d.cx - Math.max(d.sizeX, d.sizeY) * 1.4 - 12,
    x1: d.cx + Math.max(d.sizeX, d.sizeY) * 1.4 + 12,
    y0: d.cy - Math.max(d.sizeX, d.sizeY) * 1.4 - 12,
    y1: d.cy + Math.max(d.sizeX, d.sizeY) * 1.4 + 12,
  }));

  const raw = new Float32Array(W * H);
  const disp = new Uint8ClampedArray(W * H * 4);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const px = (x + 0.5) * m.kx + m.ox;
      const py = (y + 0.5) * m.ky + m.oy;

      let dv = 0;
      for (const b of db) {
        if (px < b.x0 || px > b.x1 || py < b.y0 || py > b.y1) continue;
        const shape = defectShape(b.d, px, py);
        const sign = b.d.polarity === 'bright' ? 1 : -1;
        dv += sign * defectAbsoluteAmplitude(b.d, gray) * shape;
      }

      const moire = moireLayer(panel, m, x, y);
      // 加性缺陷场 + 有界摩尔纹乘性纹理 + 平场/曝光/色偏
      let v = (v0 + dv) * (1 + MOIRE_AMPLITUDE * moire) * flat[i] * img.exposureGain * colorLuma;
      // 相机噪声(输出码域): 读出噪声 + 散粒项
      const sigmaN = img.noiseSigma + img.shotNoiseK * Math.sqrt(Math.max(v, 0));
      v += hashGaussian(x, y, img.seed + 7) * sigmaN;
      // 浮点检测域保留下限(暗部截止); 上限不钳制 —— 灰阶 255 时平场/摩尔纹/噪声
      // 会使信号略超 1, 提前钳位会在平场校正后产生大面积假残差; 显示时由 RGBA 钳制。
      if (v < 0) v = 0;
      raw[i] = v;

      // 显示: 灰度相机图(CPU 降级路径; GPU 路径提供彩色子像素视图)
      const o = i * 4;
      const g8 = (v * 255) | 0;
      disp[o] = g8; disp[o + 1] = g8; disp[o + 2] = g8; disp[o + 3] = 255;
    }
  }

  // 平场校正(除以归一化增益图)
  let corrected: Float32Array;
  if (img.flatCorrection) {
    corrected = new Float32Array(W * H);
    for (let i = 0; i < raw.length; i++) corrected[i] = raw[i] / flat[i];
  } else {
    corrected = raw.slice();
  }
  // 摩尔纹去除
  corrected = demoire(corrected, W, H, img.demoireStrength);
  // 校正后下限钳制; 上限放宽(允许高光过头, 检测相对/绝对阈值不受影响)
  for (let i = 0; i < corrected.length; i++) {
    if (corrected[i] < 0) corrected[i] = 0;
    else if (corrected[i] > 4) corrected[i] = 4;
  }

  return {
    width: W, height: H, displayRGBA: disp, corrected, flat,
    mapping: m, imagingMs: performance.now() - tStart, backend: 'cpu',
  };
}

export class CpuBackend implements Backend {
  readonly kind = 'cpu' as const;
  readonly label = 'CPU 参考管线 (TypeScript)';
  async capture(trial: Trial): Promise<ImagingOutput> {
    await new Promise((r) => setTimeout(r, 0));
    return captureCpu(trial);
  }
  async computeResidual(corrected: Float32Array, w: number, h: number, bgSigma: number) {
    const t = performance.now();
    const maps = computeResiduals(corrected, w, h, bgSigma);
    return { diff: maps.diff, score: maps.score, ms: performance.now() - t };
  }
}
