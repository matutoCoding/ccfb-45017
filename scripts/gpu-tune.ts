// GPU 4K 参数寻优：在真实 WGSL 路径上对 KPI 套件网格搜索默认检测参数
import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);

import { GpuEngine } from '../src/gpu/engine';
import { DEFAULT_PREPROCESS_PARAMS, COLOR_PRESETS, type DetectParams } from '../src/core/types';
import { DEFAULT_PANEL, makeCameraParams } from '../src/core/model';
import { buildKpiSuite } from '../src/core/generate';
import { matchDetections, computeMetrics } from '../src/core/evaluate';

const gpu = create([]);
const engine = await GpuEngine.create(gpu as unknown as GPU, 'dawn');
const panel = DEFAULT_PANEL();
const suite = buildKpiSuite(panel, 45017);
const cam = makeCameraParams('4k', 45017);
const preset = COLOR_PRESETS[0];

const cap = await engine.capture({ panel, defects: suite.defects, cam, prep: DEFAULT_PREPROCESS_PARAMS, grayCode: 128, preset });
console.log(`4K capture ${cap.width}x${cap.height} ${cap.captureMs.toFixed(0)}ms, defects=${suite.defects.length}`);

interface Row { tag: string; miss: number; fp: number; recall: number; ms: number; comps: number }
const rows: Row[] = [];

for (const bg of [40, 60, 90]) {
  for (const k of [2.5, 2.8, 3.1, 3.5]) {
    for (const minArea of [5, 10]) {
      const params: DetectParams = {
        bgSigma: bg, thresholdSigma: k, diffSmoothSigma: 1.2,
        polarity: 'both', minAreaPx: minArea, maxAreaPx: 0,
        minLengthPx: 0, maxLengthPx: 0, mergeGapPx: 3,
      };
      const det = await engine.detect(params);
      const m = matchDetections(det.components, suite.defects, cap.geometry, cap.width, cap.height);
      const metrics = computeMetrics(suite.defects, det.components, m, { detectMs: det.detectMs, residualSigma: det.sigma });
      rows.push({ tag: `bg=${bg} k=${k} minA=${minArea}`, miss: m.missedTruthIds.length, fp: m.falsePositiveComponentIds.length, recall: metrics.recall, ms: det.detectMs, comps: det.components.length });
    }
  }
}
rows.sort((a, b) => (a.miss * 1000 + a.fp) - (b.miss * 1000 + b.fp));
for (const r of rows.slice(0, 15)) {
  console.log(`${r.tag}: miss=${r.miss}/60 FP=${r.fp} recall=${(r.recall * 100).toFixed(1)}% comps=${r.comps} detect=${r.ms.toFixed(0)}ms`);
}
console.log('--- 全部 miss=0 的组合 ---');
for (const r of rows.filter((r) => r.miss === 0)) console.log(`${r.tag}: FP=${r.fp} comps=${r.comps} detect=${r.ms.toFixed(0)}ms`);
engine.dispose();
process.exit(0);
