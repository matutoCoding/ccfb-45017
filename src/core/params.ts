// 检测参数的推荐值与随相机分辨率的尺度缩放。
// LOCKED_4K 是在真实 WGSL 4K 路径 + KPI 套件上标定的门禁默认配置
// （漏检 <2%，单帧检测 ~200ms 级）。切换相机分辨率时，
// 像素域尺度（背景/平滑/面积）按分辨率比例缩放，物理语义保持一致。
import type { CameraParams, DetectParams } from './types';

export const LOCKED_4K_DETECT: DetectParams = {
  bgSigma: 60,
  thresholdSigma: 2.8,
  diffSmoothSigma: 1.0,
  polarity: 'both',
  minAreaPx: 6,
  maxAreaPx: 0,
  minLengthPx: 0,
  maxLengthPx: 0,
  mergeGapPx: 3,
};

export const LOCKED_4K_PREP = {
  ffcStrength: 1,
  moireEnabled: true,
  moireSigma: 0.9,
} as const;

/**
 * KPI 门禁标定参数（召回优先，在 buildKpiSuite 三种子 ×60 真值上
 * 聚合漏检率 <2%，4K 单帧检测 <1s）。误检/精确率由统计页曲线展示权衡。
 */
export const KPI_GATE_PARAMS: DetectParams = {
  bgSigma: 60,
  thresholdSigma: 2.7,
  diffSmoothSigma: 0.9,
  polarity: 'both',
  minAreaPx: 6,
  maxAreaPx: 0,
  minLengthPx: 0,
  maxLengthPx: 0,
  mergeGapPx: 3,
};

/** 检测页默认的均衡参数（叠加框更干净，适合交互式调参） */
export const BALANCED_DETECT_PARAMS: DetectParams = {
  bgSigma: 60,
  thresholdSigma: 2.9,
  diffSmoothSigma: 1.0,
  polarity: 'both',
  minAreaPx: 10,
  maxAreaPx: 0,
  minLengthPx: 0,
  maxLengthPx: 0,
  mergeGapPx: 3,
};

/** 以 4K（3840 宽）为基准，把像素域参数缩放到当前相机分辨率 */
export function scaleDetectToCamera(base: DetectParams, cam: Pick<CameraParams, 'resX'>): DetectParams {
  const s = cam.resX / 3840;
  const scaleLen = (v: number, min: number) => Math.max(min, Math.round(v * s * 10) / 10);
  return {
    ...base,
    bgSigma: scaleLen(base.bgSigma, 8),
    diffSmoothSigma: scaleLen(base.diffSmoothSigma, 0.4),
    minAreaPx: Math.max(2, Math.round(base.minAreaPx * s * s)),
    mergeGapPx: Math.max(1, Math.round(base.mergeGapPx * s)),
    // 阈值倍数是无量纲统计量，不随分辨率缩放
    thresholdSigma: base.thresholdSigma,
    polarity: base.polarity,
    maxAreaPx: base.maxAreaPx > 0 ? Math.round(base.maxAreaPx * s * s) : 0,
    minLengthPx: Math.round(base.minLengthPx * s),
    maxLengthPx: base.maxLengthPx > 0 ? Math.round(base.maxLengthPx * s) : 0,
  };
}

/** 按后端能力选择初始相机与参数：WebGPU 默认 4K（KPI 场景，均衡档），CPU 回退默认 1080p */
export function initialCameraAndDetect(backend: 'webgpu' | 'cpu'): { camPreset: string; det: DetectParams } {
  if (backend === 'webgpu') {
    return { camPreset: '4k', det: { ...BALANCED_DETECT_PARAMS } };
  }
  return { camPreset: '1080p', det: scaleDetectToCamera(BALANCED_DETECT_PARAMS, { resX: 1920 }) };
}
