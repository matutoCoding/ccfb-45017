// ============================================================
// OLED Mura 仿真系统 —— 共享类型定义
// 单位约定：物理尺寸 mm；亮度为归一化线性光（0..1，1 = 面板峰值）；
// 灰阶 code 0..255（8bit 驱动值）；图像坐标一律为像素，原点左上。
// ============================================================

export type PixelArrangement = 'rgb-stripe' | 'diamond';
export type DefectKind = 'point' | 'line' | 'block';
export type Polarity = 'dark' | 'bright';
export type ProfileShape = 'gaussian' | 'flat';

/** 面板录入参数 */
export interface PanelSpec {
  id: string;
  name: string;
  /** 有效显示区物理尺寸 mm */
  widthMm: number;
  heightMm: number;
  /** 面板逻辑分辨率（像素） */
  resX: number;
  resY: number;
  /** 像素排列 */
  arrangement: PixelArrangement;
  /** 亚像素结构：子像素节距占逻辑像素节距的比例（RGB 条状≈1/3） */
  subPitchXFrac: number;
  subPitchYFrac: number;
  /** 发光填充率（0..1，黑矩阵占比） */
  fill: number;
  /** 菱形排列晶格旋转/错位相位（逻辑像素单位） */
  diamondPhase: number;
  /** gamma（OLED 驱动-发光近似） */
  gamma: number;
  /** 峰值亮度 cd/m²（仅用于 SEMU 报告展示） */
  peakLum: number;
  /** 内置微弱固有不均（背景场强度，code 幅度） */
  nativeUneven: number;
  builtin?: boolean;
  createdAt: number;
}

/** 缺陷库中的缺陷模板（可调参数） */
export interface DefectTemplate {
  id: string;
  name: string;
  kind: DefectKind;
  polarity: Polarity;
  /** 对比度：峰值驱动码偏移 Δcode（0..120），经 gamma 映射为亮度差 */
  contrastCode: number;
  /** 尺寸（mm）。point = 直径；line = 长度×宽度；block = 宽×高 */
  sizeWMm: number;
  sizeHMm: number;
  /** line 走向角度（度，0 = 水平） */
  angleDeg: number;
  shape: ProfileShape;
  /** 生成实例数量（测试集生成用） */
  count: number;
  builtin?: boolean;
  createdAt: number;
}

/** 带已知真值的缺陷实例（程序生成） */
export interface DefectInstance {
  id: string;
  templateId?: string;
  kind: DefectKind;
  polarity: Polarity;
  /** 带符号峰值码偏移 */
  ampCode: number;
  /** 中心在面板物理坐标（mm，相对显示区中心） */
  cxMm: number;
  cyMm: number;
  wMm: number;
  hMm: number;
  angleDeg: number;
  shape: ProfileShape;
  /** 几何面积 mm²（SEMU 用） */
  areaMm2: number;
  /** 生成时的随机种子 */
  seed: number;
}

/** 一个完整测试集（面板 + 真值缺陷集合 + 生成条件） */
export interface TestSet {
  id: string;
  name: string;
  panelId: string;
  seed: number;
  /** 灰阶 code（0..255） */
  grayCode: number;
  /** 色偏预设 id */
  colorPresetId: string;
  defects: DefectInstance[];
  createdAt: number;
}

/** 色偏预设（通道增益 + 码偏移） */
export interface ColorPreset {
  id: string;
  name: string;
  gain: [number, number, number];
  offsetCode: [number, number, number];
  note: string;
}

/** 相机 / 成像参数 */
export interface CameraParams {
  /** 相机分辨率（传感器像素） */
  resX: number;
  resY: number;
  /** 传感器像元间距 µm */
  sensorPitchUm: number;
  /** 镜头焦距 mm */
  focalMm: number;
  /** 拍摄距离 mm（镜头到面板） */
  distanceMm: number;
  /** 构图边距系数：1 = 刚好容纳面板，>1 留边 */
  frameMargin: number;
  /** 对焦离焦 PSF sigma（相机像素） */
  focusSigmaPx: number;
  /** 镜头固有 MTF 模糊 sigma（相机像素） */
  lensSigmaPx: number;
  /** 曝光增益（线性） */
  exposureGain: number;
  /** 传感器读出噪声 sigma（归一化线性光） */
  noiseSigma: number;
  /** PRNU 像素响应不均幅度（相对） */
  prnuAmt: number;
  /** 镜头暗角幅度（0..0.3） */
  vignetteAmt: number;
  /** 随机种子 */
  seed: number;
}

/** 成像预处理参数 */
export interface PreprocessParams {
  /** 平场校正强度 0..1（1 = 完全校正） */
  ffcStrength: number;
  /** 摩尔纹去除低通 sigma（相机像素）；0 = 关闭 */
  moireSigma: number;
  /** 是否启用摩尔纹去除 */
  moireEnabled: boolean;
}

/** 检测算法参数 */
export interface DetectParams {
  /** 背景估计高斯 sigma（相机像素） */
  bgSigma: number;
  /** 差分图阈值倍数（残差 robust sigma 的倍数） */
  thresholdSigma: number;
  /** 阈值前差分平滑（匹配滤波）sigma（相机像素）；0 = 关闭 */
  diffSmoothSigma: number;
  /** 检测极性 */
  polarity: 'both' | Polarity;
  /** 最小面积（相机像素） */
  minAreaPx: number;
  /** 最大面积（相机像素，0 = 不限） */
  maxAreaPx: number;
  /** 最小长边长度（相机像素） */
  minLengthPx: number;
  /** 最大长边长度（相机像素，0 = 不限） */
  maxLengthPx: number;
  /** 同缺陷碎片合并间距（像素） */
  mergeGapPx: number;
}

/** 一次检测出的连通域 */
export interface DetectedComponent {
  id: number;
  x0: number; y0: number; x1: number; y1: number; // 像素包围盒（含）
  cx: number; cy: number;                        // 质心
  areaPx: number;
  wPx: number; hPx: number;
  /** 平均带符号残差（线性光） */
  meanDiff: number;
  /** 峰值 |残差| */
  peakDiff: number;
  polarity: Polarity;
  /** 匹配到的真值缺陷 id（评估后填充） */
  matchedTruthId?: string;
}

/** 真值-检测匹配结果 */
export interface MatchResult {
  matches: { truthId: string; componentId: number; iouGate: number; distPx: number }[];
  missedTruthIds: string[];
  falsePositiveComponentIds: number[];
}

/** 单帧评估指标 */
export interface FrameMetrics {
  truthCount: number;
  detectedCount: number;
  matchedCount: number;
  missedCount: number;
  falsePositiveCount: number;
  /** 漏检率 = 漏检真值 / 真值总数 */
  missRate: number;
  /** 误检数（每帧） */
  fpCount: number;
  precision: number;
  recall: number;
  /** 检测阶段耗时 ms（GPU 管线 + 读回 + 连通域） */
  detectMs: number;
  /** 成像阶段耗时 ms */
  captureMs: number;
  /** 残差噪声 sigma（ robust ） */
  residualSigma: number;
}

/** SEMU 人眼评估结果（单个真值缺陷） */
export interface SemuResult {
  truthId: string;
  /** 背景归一化线性亮度 */
  bgLum: number;
  /** 缺陷处峰值线性亮度 */
  defectLum: number;
  /** Weber 对比度（小数） */
  weberContrast: number;
  areaMm2: number;
  /** SEMU 指数（1 = JND 刚好可见） */
  semu: number;
  /** 人眼判定可见（SEMU >= 阈值） */
  humanVisible: boolean;
  /** 对应检测是否命中 */
  detectorFound: boolean;
  /** 人眼/检测器一致性 */
  agreement: boolean;
}

/** 运行记录（IndexedDB 持久化 + 统计页） */
export interface RunRecord {
  id: string;
  createdAt: number;
  kind: 'benchmark' | 'sweep' | 'gray' | 'color' | 'manual';
  panelName: string;
  testSetName: string;
  grayCode: number;
  colorPresetName: string;
  cameraSummary: string;
  detectParams: DetectParams;
  metrics: FrameMetrics;
  /** 每条真值的 SEMU + 命中情况 */
  semuRows?: SemuResult[];
  /** 参数扫描时的曲线点 */
  curve?: CurvePoint[];
  note?: string;
}

export interface CurvePoint {
  /** 扫描自变量值（如 thresholdSigma / bgSigma / grayCode） */
  x: number;
  /** 曲线系列名 */
  series: string;
  missRate: number;
  fpCount: number;
  recall: number;
  precision: number;
  semuAvg?: number;
  detectMs?: number;
}

/** 引擎能力状态 */
export interface GpuStatus {
  available: boolean;
  reason?: string;
  adapter?: string;
  device?: string;
  /** 实际使用的后端：webgpu | cpu-fallback | node-dawn */
  backend: 'webgpu' | 'cpu' | 'dawn';
}

export const DEFAULT_DETECT_PARAMS: DetectParams = {
  // 与 src/core/params.ts 的 LOCKED_4K_DETECT 保持一致（4K KPI 标定值）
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

export const DEFAULT_PREPROCESS_PARAMS: PreprocessParams = {
  ffcStrength: 1,
  moireSigma: 0.9,
  moireEnabled: true,
};

export const COLOR_PRESETS: ColorPreset[] = [
  { id: 'neutral', name: '标准 D65', gain: [1, 1, 1], offsetCode: [0, 0, 0], note: '基准白平衡' },
  { id: 'warm', name: '暖色调（R+ B−）', gain: [1.06, 1.0, 0.92], offsetCode: [2, 0, -2], note: '低灰阶偏暖更明显' },
  { id: 'cool', name: '冷色调（B+ R−）', gain: [0.94, 1.0, 1.08], offsetCode: [-2, 0, 2], note: '高蓝增益' },
  { id: 'greenish', name: '偏绿（G+）', gain: [0.97, 1.07, 0.97], offsetCode: [0, 2, 0], note: 'OLED 常见绿偏' },
  { id: 'lowgray-red', name: '低灰红偏', gain: [1.12, 0.96, 0.9], offsetCode: [6, 0, -4], note: '暗场色偏放大' },
];
