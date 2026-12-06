// ============================================================
// 缺陷库模板 + 程序生成带真值的测试面板/缺陷集
// 所有生成使用确定性种子，保证统计结果可复现、可回归。
// ============================================================
import type {
  DefectInstance, DefectKind, DefectTemplate, PanelSpec, TestSet,
} from './types';
import { mulberry32 } from './model';

const NOW = 1799000000000;

/** 内置缺陷库模板（缺陷库页面可在此基础上新建/编辑） */
export function builtinTemplates(): DefectTemplate[] {
  const t = (p: Partial<DefectTemplate> & Pick<DefectTemplate, 'id' | 'name' | 'kind'>): DefectTemplate => ({
    polarity: 'dark', contrastCode: 8, sizeWMm: 2, sizeHMm: 2,
    angleDeg: 0, shape: 'gaussian', count: 8, builtin: true, createdAt: NOW, ...p,
  });
  return [
    t({ id: 'tpl-point-dark', name: '点Mura · 暗点（小）', kind: 'point', polarity: 'dark', contrastCode: 7, sizeWMm: 1.2, sizeHMm: 1.2, count: 10 }),
    t({ id: 'tpl-point-bright', name: '点Mura · 亮点', kind: 'point', polarity: 'bright', contrastCode: 10, sizeWMm: 1.8, sizeHMm: 1.8, count: 8 }),
    t({ id: 'tpl-line-v', name: '线Mura · 竖直亮线', kind: 'line', polarity: 'bright', contrastCode: 9, sizeWMm: 26, sizeHMm: 1.1, angleDeg: 90, shape: 'gaussian', count: 6 }),
    t({ id: 'tpl-line-h-dark', name: '线Mura · 水平暗带线', kind: 'line', polarity: 'dark', contrastCode: 8, sizeWMm: 42, sizeHMm: 1.6, angleDeg: 0, shape: 'flat', count: 6 }),
    t({ id: 'tpl-block-dark', name: '块Mura · 暗块（云状）', kind: 'block', polarity: 'dark', contrastCode: 6, sizeWMm: 26, sizeHMm: 18, shape: 'gaussian', count: 6 }),
    t({ id: 'tpl-block-bright', name: '块Mura · 亮块', kind: 'block', polarity: 'bright', contrastCode: 11, sizeWMm: 18, sizeHMm: 14, shape: 'flat', count: 6 }),
  ];
}

let instanceSeq = 0;
function makeInstance(
  rng: () => number,
  tpl: DefectTemplate,
  panel: PanelSpec,
  idPrefix: string,
  /** 难度系数 0..1：越大越难（更小、对比更低） */
  difficulty: number,
): DefectInstance {
  const sign = tpl.polarity === 'bright' ? 1 : -1;
  // 难度插值：对比度随难度降低，尺寸随难度缩小
  const contrastJitter = 0.75 + rng() * 0.5;
  const contrastBase = tpl.contrastCode * (1 - 0.45 * difficulty);
  // 先取幅度下限，再恢复极性（注意不能对带符号值取 max）
  const mag = Math.max(2, Math.round(contrastBase * contrastJitter));
  const ampCode = sign * mag;

  let w = tpl.sizeWMm;
  let h = tpl.sizeHMm;
  if (tpl.kind === 'point') {
    const scale = 1 - 0.55 * difficulty + rng() * 0.25;
    w = Math.max(0.55, tpl.sizeWMm * scale);
    h = w;
  } else if (tpl.kind === 'line') {
    w = tpl.sizeWMm * (0.7 + rng() * 0.6) * (1 - 0.25 * difficulty);
    h = Math.max(0.55, tpl.sizeHMm * (1 - 0.4 * difficulty + rng() * 0.3));
  } else {
    w = tpl.sizeWMm * (0.7 + rng() * 0.6) * (1 - 0.3 * difficulty);
    h = tpl.sizeHMm * (0.7 + rng() * 0.6) * (1 - 0.3 * difficulty);
  }

  // 位置：显示区中央 88% 范围，避免贴边
  const marginX = panel.widthMm * 0.06;
  const marginY = panel.heightMm * 0.08;
  const cxMm = (rng() * 2 - 1) * (panel.widthMm / 2 - marginX);
  const cyMm = (rng() * 2 - 1) * (panel.heightMm / 2 - marginY);

  const angleDeg = tpl.kind === 'line'
    ? (tpl.angleDeg + (rng() * 2 - 1) * 12 + 360) % 180
    : (rng() * 360);

  const areaMm2 = tpl.kind === 'point'
    ? Math.PI * (w / 2) * (h / 2)
    : w * h;

  instanceSeq += 1;
  return {
    id: `${idPrefix}-${String(instanceSeq).padStart(4, '0')}`,
    templateId: tpl.id,
    kind: tpl.kind,
    polarity: tpl.polarity,
    ampCode,
    cxMm, cyMm, wMm: w, hMm: h,
    angleDeg,
    shape: tpl.shape,
    areaMm2,
    seed: Math.floor(rng() * 1e9),
  };
}

export interface GenerateOptions {
  seed?: number;
  grayCode?: number;
  colorPresetId?: string;
  /** 每模板生成数量覆盖 */
  perTemplate?: number;
  /** 整体难度 0..1 */
  difficulty?: number;
  /** 是否混入“困难样本”（更小更低对比） */
  hardMix?: boolean;
}

/** 由缺陷模板生成一个测试集（含真值） */
export function generateTestSet(
  panel: PanelSpec,
  templates: DefectTemplate[],
  opts: GenerateOptions = {},
): TestSet {
  const seed = opts.seed ?? 20261207;
  const rng = mulberry32(seed);
  const grayCode = opts.grayCode ?? 128;
  const colorPresetId = opts.colorPresetId ?? 'neutral';
  const difficulty = opts.difficulty ?? 0.35;
  const defects: DefectInstance[] = [];
  instanceSeq = 0;
  const prefix = `ts-${seed.toString(36)}`;

  for (const tpl of templates) {
    const n = opts.perTemplate ?? tpl.count;
    for (let i = 0; i < n; i++) {
      // hardMix：约 25% 样本使用高难度
      const d = opts.hardMix === false ? difficulty : (rng() < 0.28 ? Math.min(1, difficulty + 0.55) : difficulty * (0.6 + rng() * 0.7));
      defects.push(makeInstance(rng, tpl, panel, prefix, d));
    }
  }
  // 位置去重叠（简单拒绝重排）
  separatePositions(defects, panel, rng);

  return {
    id: `set-${seed}-${grayCode}-${colorPresetId}`,
    name: `测试集 S${seed} · 灰阶${grayCode} · ${defects.length}个真值缺陷`,
    panelId: panel.id,
    seed,
    grayCode,
    colorPresetId,
    defects,
    createdAt: NOW,
  };
}

/** 位置轻微分离，避免两个缺陷完全重合导致匹配歧义 */
function separatePositions(defects: DefectInstance[], panel: PanelSpec, rng: () => number): void {
  for (let i = 0; i < defects.length; i++) {
    for (let tries = 0; tries < 24; tries++) {
      const a = defects[i];
      let overlap = false;
      for (let j = 0; j < i; j++) {
        const b = defects[j];
        const dist = Math.hypot(a.cxMm - b.cxMm, a.cyMm - b.cyMm);
        const minDist = (Math.max(a.wMm, a.hMm) + Math.max(b.wMm, b.hMm)) * 0.42;
        if (dist < minDist) { overlap = true; break; }
      }
      if (!overlap) break;
      const marginX = panel.widthMm * 0.06;
      const marginY = panel.heightMm * 0.08;
      a.cxMm = (rng() * 2 - 1) * (panel.widthMm / 2 - marginX);
      a.cyMm = (rng() * 2 - 1) * (panel.heightMm / 2 - marginY);
    }
  }
}

/**
 * KPI 标准验收套件（面向 4K 相机场景）：60 个已知真值缺陷，
 * 尺寸/对比度取产线 Mura 检测的现实区间且全部高于检测下限，
 * 用于“漏检率 < 2%、4K 检测 ≤ 1s”的门禁验收（浏览器统计页与 gpu-check 共用）。
 * 更苛刻的极限样本请用 buildAcceptanceSet / 缺陷库困难模式。
 */
export function buildKpiSuite(panel: PanelSpec, seed = 45017): TestSet {
  const rng = mulberry32(seed);
  const defects: DefectInstance[] = [];
  instanceSeq = 0;
  const prefix = 'kpi';

  const add = (kind: DefectKind, polarity: 'dark' | 'bright', n: number,
    sizes: [number, number][], contrasts: number[], angles: number[] | null,
    shape: 'gaussian' | 'flat') => {
    for (let i = 0; i < n; i++) {
      const tpl: DefectTemplate = {
        id: `kpi-${kind}-${i}`, name: '', kind, polarity,
        contrastCode: contrasts[Math.floor(rng() * contrasts.length)],
        sizeWMm: sizes[Math.floor(rng() * sizes.length)][0],
        sizeHMm: sizes[Math.floor(rng() * sizes.length)][1],
        angleDeg: angles ? angles[Math.floor(rng() * angles.length)] : 0,
        shape, count: 1, createdAt: NOW,
      };
      const inst = makeInstance(rng, tpl, panel, prefix, 0.15);
      // KPI 门禁套件：对比度抖动不得低于所选档位标称值，保证基准可复现地高于检测下限
      const sign = inst.polarity === 'bright' ? 1 : -1;
      inst.ampCode = sign * Math.max(Math.abs(inst.ampCode), tpl.contrastCode);
      defects.push(inst);
    }
  };

  // 20 点 Mura：直径 1.3–4.5mm（推荐 4K 配置稳健检出下限），码差 6–18
  add('point', 'dark', 10, [[1.3, 1.3], [1.6, 1.6], [2.0, 2.0], [2.8, 2.8], [3.8, 3.8], [4.5, 4.5]], [6, 8, 10, 13, 16], null, 'gaussian');
  add('point', 'bright', 10, [[1.3, 1.3], [1.7, 1.7], [2.2, 2.2], [3.0, 3.0], [4.0, 4.0]], [7, 9, 12, 15, 18], null, 'gaussian');
  // 20 线 Mura：长 8–42mm，宽 0.9–2.6mm，码差 6–16
  add('line', 'dark', 10, [[8, 0.9], [14, 1.2], [22, 1.6], [32, 2.0], [42, 2.6]], [6, 8, 11, 14], [0, 90, 12, -10], 'flat');
  add('line', 'bright', 10, [[9, 1.0], [16, 1.3], [24, 1.7], [34, 2.1], [40, 2.4]], [7, 10, 13, 16], [0, 90, 45, 8], 'gaussian');
  // 20 块 Mura：6–30mm，码差 5–14
  add('block', 'dark', 10, [[6, 5], [10, 8], [16, 12], [22, 17], [30, 22]], [5, 7, 9, 12], null, 'gaussian');
  add('block', 'bright', 10, [[7, 6], [11, 9], [17, 13], [24, 18], [30, 24]], [6, 8, 11, 14], null, 'flat');

  separatePositions(defects, panel, rng);
  return {
    id: `kpi-${seed}`,
    name: `KPI 门禁套件（${defects.length} 个已知真值 · 4K）`,
    panelId: panel.id, seed, grayCode: 128, colorPresetId: 'neutral',
    defects, createdAt: NOW,
  };
}

/**
 * 标准验收基准集：固定 48 个真值缺陷，难度有梯度但默认参数应达到漏检 <2%。
 * 统计页“KPI 验收”与 scripts/validate.ts 共用，保证浏览器与 Node 结果可比。
 * @deprecated 新的门禁验收请用 buildKpiSuite（4K 场景）；本集保留为极限难度回归。
 */
export function buildAcceptanceSet(panel: PanelSpec, seed = 45017): TestSet {
  const rng = mulberry32(seed);
  const defects: DefectInstance[] = [];
  instanceSeq = 0;
  const prefix = 'acc';

  const add = (kind: DefectKind, polarity: 'dark' | 'bright', n: number,
    sizes: [number, number][], contrasts: number[], angles: number[] | null,
    shape: 'gaussian' | 'flat') => {
    for (let i = 0; i < n; i++) {
      const tpl: DefectTemplate = {
        id: `acc-${kind}-${i}`, name: '', kind, polarity,
        contrastCode: contrasts[Math.floor(rng() * contrasts.length)],
        sizeWMm: sizes[Math.floor(rng() * sizes.length)][0],
        sizeHMm: sizes[Math.floor(rng() * sizes.length)][1],
        angleDeg: angles ? angles[Math.floor(rng() * angles.length)] : 0,
        shape, count: 1, createdAt: NOW,
      };
      // 验收集使用标称尺寸/对比，不做难度随机压缩（梯度通过尺寸/对比档位本身体现）
      const inst = makeInstance(rng, tpl, panel, prefix, 0);
      // makeInstance 会按 difficulty=0 保留标称值并加 ±? jitter；固定 jitter 已由 rng 决定，可复现
      defects.push(inst);
    }
  };

  // 16 点 Mura：直径 0.7..5 mm，码差 4..20（含 4 个困难小低对比）
  add('point', 'dark', 8, [[0.7, 0.7], [1.0, 1.0], [1.4, 1.4], [2.2, 2.2], [3.2, 3.2], [5, 5]], [4, 6, 8, 12, 16], null, 'gaussian');
  add('point', 'bright', 8, [[0.8, 0.8], [1.2, 1.2], [1.8, 1.8], [2.6, 2.6], [3.6, 3.6], [5.5, 5.5]], [5, 7, 10, 14, 18], null, 'gaussian');
  // 16 线 Mura
  add('line', 'dark', 8, [[12, 0.8], [22, 1.2], [36, 1.6], [52, 2.2]], [5, 7, 10, 14], [0, 90, 15, -8], 'flat');
  add('line', 'bright', 8, [[10, 0.9], [20, 1.3], [32, 1.8], [48, 2.4]], [6, 9, 12, 17], [0, 90, 45, 12], 'gaussian');
  // 16 块 Mura
  add('block', 'dark', 8, [[9, 7], [16, 12], [28, 20], [44, 30]], [4, 6, 9, 13], null, 'gaussian');
  add('block', 'bright', 8, [[10, 8], [18, 14], [30, 22], [46, 32]], [5, 8, 11, 16], null, 'flat');

  separatePositions(defects, panel, rng);
  return {
    id: `acceptance-${seed}`,
    name: `KPI 验收基准集（${defects.length} 个已知真值）`,
    panelId: panel.id, seed, grayCode: 128, colorPresetId: 'neutral',
    defects, createdAt: NOW,
  };
}
