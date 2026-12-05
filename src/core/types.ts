/**
 * OLED Mura 检测仿真系统 —— 领域类型定义
 * 所有坐标约定:
 *  - 面板坐标系: 以面板逻辑像素为单位, 原点在左上角, x∈[0,resW], y∈[0,resH]
 *  - 相机坐标系: 以相机图像像素为单位, x∈[0,camW], y∈[0,camH]
 */

export type LayoutKind = 'rgb-stripe' | 'diamond';

export interface PanelConfig {
  id: string;
  name: string;
  /** 有效显示区物理尺寸 mm */
  widthMm: number;
  heightMm: number;
  /** 面板逻辑分辨率(像素) */
  resW: number;
  resH: number;
  /** 像素排列: RGB 条状 / 钻石(Pentile) */
  layout: LayoutKind;
  /** 子像素开口率 0..1 */
  fillFactor: number;
  /** 钻石排列的子像素晶格间距(以面板像素节距为 1) */
  diamondPitch: number;
  /** 面板电光转换 gamma: 亮度 L=(code/255)^gamma */
  gamma: number;
  /** 白场最大亮度 cd/m² */
  maxBrightness: number;
  builtin?: boolean;
  createdAt: number;
}

export type DefectType = 'point' | 'line' | 'block';
export type Polarity = 'bright' | 'dark';

/** 单个真值缺陷(几何参数均在面板逻辑像素坐标系) */
export interface DefectSpec {
  id: string;
  type: DefectType;
  polarity: Polarity;
  /** 中心(面板像素) */
  cx: number;
  cy: number;
  /**
   * 特征尺寸(面板像素):
   *  point: 高斯半径 sigma
   *  line : 长度
   *  block: x 方向半轴/ sigma
   */
  sizeX: number;
  /** point: 同 sizeX; line: 线宽; block: y 方向半轴/sigma */
  sizeY: number;
  /** 旋转角(度) */
  angleDeg: number;
  /** 边缘柔和度 0..1 */
  softness: number;
  /** 对比度: 参考灰阶 refGray(128) 处的相对亮度偏差 ΔL/L */
  contrast: number;
  /** 生成批次种子(用于复现) */
  seed: number;
}

/** 缺陷库模板(可调参数范围, 用于批量生成带真值缺陷) */
export interface DefectTemplate {
  id: string;
  name: string;
  type: DefectType;
  polarity: Polarity;
  sizeXRange: [number, number];
  sizeYRange: [number, number];
  angleRange: [number, number];
  contrastRange: [number, number];
  softnessRange: [number, number];
  count: number;
  enabled: boolean;
  builtin?: boolean;
}

export interface DefectSet {
  id: string;
  name: string;
  panelId: string;
  seed: number;
  defects: DefectSpec[];
  createdAt: number;
  builtin?: boolean;
}

/** 成像仿真参数 */
export interface ImagingParams {
  camW: number;
  camH: number;
  /** 相机传感器宽度 mm(1" 工业相机约 12.8) */
  sensorWidthMm: number;
  /** 镜头焦距 mm */
  focalMm: number;
  /** 工作距离 mm */
  workingDistanceMm: number;
  /** true=自动取整面板视野(FOV=面板尺寸); false=按焦距/工作距离计算 */
  fitPanel: boolean;
  /** 光圈 F 值 */
  apertureF: number;
  /** 对焦 0(清晰)..100(严重离焦) */
  focus: number;
  /** 镜头残余 PSF sigma(相机像素) */
  lensBaseSigma: number;
  /** 曝光增益(时间×ISO 归一化) */
  exposureGain: number;
  /** 相机 ISP gamma(1 = 线性 raw) */
  gamma: number;
  /** 读出噪声 sigma(归一化信号) */
  noiseSigma: number;
  /** 散粒噪声系数 */
  shotNoiseK: number;
  /** 噪声/生成种子 */
  seed: number;
  /** 色偏: RGB 通道增益 */
  colorR: number;
  colorG: number;
  colorB: number;
  /** 平场校正 */
  flatCorrection: boolean;
  /** 摩尔纹去除强度 0..1.5 */
  demoireStrength: number;
}

/** 检测算法参数 */
export interface DetectParams {
  /** 背景估计尺度 sigma(相机像素) */
  bgSigma: number;
  /** 阈值模式: 相对对比度 / 绝对亮度差 */
  thresholdMode: 'relative' | 'absolute';
  /** 相对模式: 分数(0.008=0.8%); 绝对模式: 归一化亮度差 */
  threshold: number;
  /** 极性过滤 */
  polarity: 'both' | 'bright' | 'dark';
  /** 连通域最小面积 px */
  minArea: number;
  /** 连通域最大面积 px(0=不限) */
  maxArea: number;
  /** 最大外接边长过滤 px(0=不限) */
  maxLength: number;
  /** 形态学开运算半径(去孤立噪点) */
  morphRadius: number;
  /** 噪声自适应阈值系数 k: 有效阈值=max(threshold, k*robustSigma); 0=关闭 */
  adaptiveK: number;
}

export interface SemuParams {
  viewingDistanceMm: number;
  /** SEMU 标定系数(使 1% 对比度、中等尺寸在 128 灰阶≈SEMU 1) */
  calibK: number;
  /** 对比度定义参考灰阶 */
  refGray: number;
}

/** 一次完整试验: 面板 + 真值缺陷 + 灰阶 + 成像参数 */
export interface Trial {
  id: string;
  name: string;
  panel: PanelConfig;
  defects: DefectSpec[];
  gray: number;
  imaging: ImagingParams;
  tag?: string;
}

export interface DetectionComponent {
  id: number;
  cx: number;
  cy: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  area: number;
  maxScore: number;
  meanScore: number;
  polarity: Polarity;
  matchedTruthId?: string;
  overlapPixels: number;
}

export interface TruthMatch {
  truthId: string;
  componentId: number;
  overlap: number;
  truthArea: number;
}

export interface DetectionResult {
  width: number;
  height: number;
  /** 阈值+极性后的二值掩膜(形态学后) */
  mask: Uint8Array;
  /** 有符号相对差分 score=(C-B)/B */
  score: Float32Array;
  /** 背景估计 */
  background: Float32Array;
  components: DetectionComponent[];
  matches: TruthMatch[];
  /** 每个真值像素的标号(1..N), 0=背景 */
  truthLabel: Int16Array;
  tp: number;
  fn: number;
  fp: number;
  missedTruthIds: string[];
  timingMs: { background: number; threshold: number; cc: number; total: number };
  backend: 'webgpu' | 'cpu';
  /** 实际生效阈值(含自适应) */
  effThreshold?: number;
  /** score 鲁棒噪声估计(相对) */
  noiseSigmaRel?: number;
}

export interface TrialMetrics {
  trialId: string;
  name: string;
  gray: number;
  is4k: boolean;
  nTruth: number;
  tp: number;
  fn: number;
  fp: number;
  missRate: number;
  fpPerImage: number;
  byType: Record<DefectType, { n: number; missed: number }>;
  timingMs: number;
  backend: string;
}

/** 一次统计评估运行记录(存 IndexedDB) */
export interface EvalRunRecord {
  id: string;
  createdAt: number;
  seed: number;
  trialCount: number;
  params: DetectParams;
  thresholds?: number[];
  metrics: TrialMetrics[];
  /** 阈值扫描曲线 */
  sweep?: ThresholdPoint[];
  summary: {
    totalTruth: number;
    totalMiss: number;
    missRate: number;
    totalFp: number;
    maxDetectMs4k: number;
    meetsMissTarget: boolean;
    meetsTimeTarget: boolean;
    backend: string;
  };
}

export interface ThresholdPoint {
  threshold: number;
  missRate: number;
  fpTotal: number;
  tp: number;
  fn: number;
}

export interface KvRecord {
  key: string;
  value: unknown;
}
