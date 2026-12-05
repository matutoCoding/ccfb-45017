import type {
  PanelConfig, DefectSpec, DefectTemplate, DefectSet, Trial, ImagingParams,
} from './types';
import { Rng, uid } from './rng';
import { defaultImaging } from './defaults';

/** 按模板在指定面板上程序化生成带已知真值的缺陷 */
export function generateDefects(
  panel: PanelConfig,
  templates: DefectTemplate[],
  seed: number,
  opts: { total?: number; minMargin?: number } = {},
): DefectSpec[] {
  const rng = new Rng(seed);
  const margin = opts.minMargin ?? Math.max(24, Math.round(panel.resW * 0.03));
  const enabled = templates.filter((t) => t.enabled);
  const specs: DefectSpec[] = [];
  let guard = 0;
  const target = opts.total ?? enabled.reduce((s, t) => s + t.count, 0);

  while (specs.length < target && guard < target * 40) {
    guard++;
    const tpl = rng.pick(enabled);
    const sizeX = rng.range(tpl.sizeXRange[0], tpl.sizeXRange[1]);
    const sizeY = rng.range(tpl.sizeYRange[0], tpl.sizeYRange[1]);
    const angleDeg = rng.range(tpl.angleRange[0], tpl.angleRange[1]);
    const softness = rng.range(tpl.softnessRange[0], tpl.softnessRange[1]);
    const contrast = rng.range(tpl.contrastRange[0], tpl.contrastRange[1]);

    // 线/块的外接半径用于边距约束
    const halfDiag = 0.5 * Math.hypot(sizeX, sizeY);
    const cx = rng.range(margin + halfDiag, panel.resW - margin - halfDiag);
    const cy = rng.range(margin + halfDiag, panel.resH - margin - halfDiag);

    // 简单去重: 与已有缺陷中心保持距离
    const tooClose = specs.some((d) => Math.hypot(d.cx - cx, d.cy - cy) < 0.6 * (halfDiag + 0.5 * Math.hypot(d.sizeX, d.sizeY)) + 30);
    if (tooClose) continue;

    specs.push({
      id: `d-${seed.toString(36)}-${specs.length + 1}`,
      type: tpl.type,
      polarity: tpl.polarity,
      cx, cy, sizeX, sizeY, angleDeg, softness, contrast,
      seed: (seed + specs.length * 7919) >>> 0,
    });
  }
  return specs;
}

export function generateDefectSet(
  panel: PanelConfig,
  templates: DefectTemplate[],
  seed: number,
  name: string,
): DefectSet {
  return {
    id: uid('set'),
    name,
    panelId: panel.id,
    seed,
    defects: generateDefects(panel, templates, seed),
    createdAt: Date.now(),
    builtin: true,
  };
}

/**
 * 生成标准评估试验集: 覆盖 3 块面板 × 多个灰阶 × 多种相机配置,
 * 每个试验都带已知真值缺陷。用于统计漏检/误检与参数曲线。
 */
export function generateBenchmarkTrials(panels: PanelConfig[], seed = 45017): Trial[] {
  const rng = new Rng(seed);
  const trials: Trial[] = [];
  const grays = [32, 64, 128, 192, 255];
  let idx = 0;

  for (const panel of panels) {
    const is4k = panel.resW >= 3840;
    // 每块面板生成 2 组不同缺陷(不同种子)
    for (let g = 0; g < 2; g++) {
      const defectSeed = (seed + idx * 104729) >>> 0;
      const defects = generateDefects(panel, BUILTIN_TEMPLATES_FOR_BENCH, defectSeed, { total: is4k ? 26 : 18 });
      for (const gray of grays) {
        const img: ImagingParams = {
          ...defaultImaging(),
          // 4K 面板用 4K 相机; FHD 钻石屏用 1080x2340 相机
          camW: panel.resW >= 3840 ? 3840 : panel.layout === 'diamond' ? 1080 : Math.min(panel.resW, 1920),
          camH: panel.resW >= 3840 ? 2160 : panel.layout === 'diamond' ? 2340 : Math.min(panel.resH, 1080),
          seed: (defectSeed + gray * 13 + g) >>> 0,
          focus: rng.range(4, 22),
          noiseSigma: rng.range(0.0006, 0.0012),
        };
        trials.push({
          id: `trial-${idx}-${gray}`,
          name: `${panel.name.split(' ·')[0]} · 灰阶 ${gray}${g ? ' · 组B' : ''}`,
          panel, defects, gray, imaging: img,
          tag: is4k ? '4k' : 'fhd',
        });
        idx++;
      }
    }
  }
  return trials;
}

/** 评估用模板(对比度分布覆盖弱缺陷, 用于压测 <2% 漏检目标) */
const BUILTIN_TEMPLATES_FOR_BENCH: DefectTemplate[] = [
  { id: 'b-pd', name: '点暗', type: 'point', polarity: 'dark', sizeXRange: [2, 7], sizeYRange: [2, 7], angleRange: [0, 0], contrastRange: [0.025, 0.16], softnessRange: [0.2, 0.55], count: 8, enabled: true },
  { id: 'b-pb', name: '点亮', type: 'point', polarity: 'bright', sizeXRange: [2, 7], sizeYRange: [2, 7], angleRange: [0, 0], contrastRange: [0.025, 0.14], softnessRange: [0.2, 0.55], count: 6, enabled: true },
  { id: 'b-ld', name: '线暗', type: 'line', polarity: 'dark', sizeXRange: [40, 280], sizeYRange: [1, 3.5], angleRange: [0, 180], contrastRange: [0.018, 0.09], softnessRange: [0.1, 0.3], count: 5, enabled: true },
  { id: 'b-lb', name: '线亮', type: 'line', polarity: 'bright', sizeXRange: [40, 260], sizeYRange: [1, 3.5], angleRange: [0, 180], contrastRange: [0.018, 0.09], softnessRange: [0.1, 0.3], count: 4, enabled: true },
  { id: 'b-bd', name: '块暗', type: 'block', polarity: 'dark', sizeXRange: [40, 240], sizeYRange: [30, 180], angleRange: [0, 180], contrastRange: [0.012, 0.07], softnessRange: [0.35, 0.75], count: 6, enabled: true },
  { id: 'b-bb', name: '块亮', type: 'block', polarity: 'bright', sizeXRange: [40, 220], sizeYRange: [30, 160], angleRange: [0, 180], contrastRange: [0.012, 0.06], softnessRange: [0.35, 0.75], count: 5, enabled: true },
];
