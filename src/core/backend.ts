import type { Trial } from './types';
import type { Mapping } from './model';

/** 一次成像仿真的输出(相机图 + 校正后检测信号) */
export interface ImagingOutput {
  width: number;
  height: number;
  /** 相机输出 RGBA8(供 Canvas 显示) */
  displayRGBA: Uint8ClampedArray;
  /** 平场校正 + 摩尔纹去除后的检测域灰度信号 [0,1] */
  corrected: Float32Array;
  /** 平场增益图(归一化均值≈1) */
  flat: Float32Array;
  mapping: Mapping;
  imagingMs: number;
  backend: 'cpu' | 'webgpu';
}

/** 后端统一接口: CPU 参考实现 / WebGPU(WGSL) 实现 */
export interface Backend {
  readonly kind: 'cpu' | 'webgpu';
  readonly label: string;
  /** 成像仿真(含平场校正、摩尔纹去除) */
  capture(trial: Trial): Promise<ImagingOutput>;
  /** 背景估计 + 差分 -> 融合绝对残差 diff 与相对 score(WGSL 或 CPU 同构金字塔) */
  computeResidual(corrected: Float32Array, w: number, h: number, bgSigma: number): Promise<{
    diff: Float32Array; score: Float32Array; ms: number;
  }>;
}
