import type {
  PanelConfig, DefectTemplate, ImagingParams, DetectParams, SemuParams,
} from './types';

/** 内置测试面板: 4K RGB 条状 + FHD 钻石排列, 均为程序生成、带已知真值 */
export function defaultPanels(): PanelConfig[] {
  const now = Date.now();
  return [
    {
      id: 'panel-4k-stripe',
      name: '4K 条状 RGB · 32" 测试面板',
      widthMm: 698.4, heightMm: 392.85,
      resW: 3840, resH: 2160,
      layout: 'rgb-stripe',
      fillFactor: 0.82,
      diamondPitch: 1,
      gamma: 2.2,
      maxBrightness: 320,
      builtin: true,
      createdAt: now,
    },
    {
      id: 'panel-fhd-diamond',
      name: 'FHD 钻石(Pentile) · 6.1" 手机屏',
      widthMm: 68.4, heightMm: 142.2,
      resW: 1080, resH: 2340,
      layout: 'diamond',
      fillFactor: 0.72,
      diamondPitch: 0.92,
      gamma: 2.2,
      maxBrightness: 520,
      builtin: true,
      createdAt: now,
    },
    {
      id: 'panel-2k-stripe',
      name: '2K 条状 RGB · 27" 监控屏',
      widthMm: 597.9, heightMm: 336.3,
      resW: 2560, resH: 1440,
      layout: 'rgb-stripe',
      fillFactor: 0.85,
      diamondPitch: 1,
      gamma: 2.2,
      maxBrightness: 280,
      builtin: true,
      createdAt: now,
    },
  ];
}

/** 缺陷库模板: 点/线/块 × 亮/暗, 尺寸对比度范围可调 */
export function defaultDefectTemplates(): DefectTemplate[] {
  const now = Date.now();
  const t = (d: Partial<DefectTemplate> & Pick<DefectTemplate, 'id' | 'name' | 'type' | 'polarity'>): DefectTemplate => ({
    sizeXRange: [3, 10], sizeYRange: [3, 10], angleRange: [0, 0],
    contrastRange: [0.02, 0.12], softnessRange: [0.15, 0.5], count: 6, enabled: true, ...d,
  });
  return [
    t({ id: 'tpl-point-dark', name: '点 Mura · 暗点', type: 'point', polarity: 'dark',
      sizeXRange: [2, 8], sizeYRange: [2, 8], contrastRange: [0.03, 0.18], softnessRange: [0.2, 0.6], count: 8 }),
    t({ id: 'tpl-point-bright', name: '点 Mura · 亮点', type: 'point', polarity: 'bright',
      sizeXRange: [2, 8], sizeYRange: [2, 8], contrastRange: [0.03, 0.16], softnessRange: [0.2, 0.6], count: 6 }),
    t({ id: 'tpl-line-dark', name: '线 Mura · 暗线(划伤/栅极)', type: 'line', polarity: 'dark',
      sizeXRange: [40, 320], sizeYRange: [1, 4], angleRange: [0, 180], contrastRange: [0.02, 0.1], softnessRange: [0.1, 0.35], count: 5 }),
    t({ id: 'tpl-line-bright', name: '线 Mura · 亮线', type: 'line', polarity: 'bright',
      sizeXRange: [40, 300], sizeYRange: [1, 4], angleRange: [0, 180], contrastRange: [0.02, 0.1], softnessRange: [0.1, 0.35], count: 4 }),
    t({ id: 'tpl-block-dark', name: '块 Mura · 暗斑(均匀性)', type: 'block', polarity: 'dark',
      sizeXRange: [40, 260], sizeYRange: [30, 200], angleRange: [0, 180], contrastRange: [0.015, 0.08], softnessRange: [0.35, 0.8], count: 6 }),
    t({ id: 'tpl-block-bright', name: '块 Mura · 亮斑', type: 'block', polarity: 'bright',
      sizeXRange: [40, 240], sizeYRange: [30, 180], angleRange: [0, 180], contrastRange: [0.015, 0.07], softnessRange: [0.35, 0.8], count: 5 }),
  ];
}

/** 默认成像参数: 4K 相机拍 4K 面板, 标准镜头/对焦/曝光 */
export function defaultImaging(): ImagingParams {
  return {
    camW: 3840, camH: 2160,
    sensorWidthMm: 12.8,
    focalMm: 35,
    workingDistanceMm: 600,
    fitPanel: true,
    apertureF: 2.8,
    focus: 12,                 // 轻微离焦, 模拟真实镜头
    lensBaseSigma: 0.55,
    exposureGain: 1.0,
    gamma: 2.2,               // 相机 ISP gamma(2.2=常规 sRGB 输出; 1=线性 raw)
    noiseSigma: 0.0012,
    shotNoiseK: 0.0012,
    seed: 20261206,
    colorR: 1.0, colorG: 1.0, colorB: 1.0,
    flatCorrection: true,
    demoireStrength: 1.0,
  };
}

/** 默认检测参数 —— 经基准集标定(绝对差分模式), 目标漏检率 <2% */
export function defaultDetect(): DetectParams {
  return {
    bgSigma: 160,
    thresholdMode: 'absolute',
    threshold: 0.003,         // 归一化亮度差 ≈ 0.77/255 级
    polarity: 'both',
    minArea: 32,
    maxArea: 0,
    maxLength: 0,
    morphRadius: 0,
    adaptiveK: 0,             // 0=固定阈值; >0 启用鲁棒噪声自适应
  };
}

export function defaultSemu(): SemuParams {
  return {
    viewingDistanceMm: 500,
    calibK: 1.0,
    refGray: 128,
  };
}

/** 统计评估用的相对对比度阈值扫描 */
export const THRESHOLD_SWEEP = [0.004, 0.006, 0.008, 0.01, 0.012, 0.016, 0.02, 0.025, 0.03, 0.04];

/** 绝对亮度差阈值扫描(归一化, 对应 8-bit 约 0.5~2 级) */
export const ABS_THRESHOLD_SWEEP = [0.0018, 0.0022, 0.0026, 0.003, 0.0035, 0.004, 0.005, 0.006, 0.008];

/** 灰阶扫描(验证低灰阶 Mura 更明显) */
export const GRAY_SWEEP = [16, 32, 48, 64, 96, 128, 192, 255];

export const TARGET_MISS_RATE = 0.02;
export const TARGET_4K_DETECT_MS = 1000;
