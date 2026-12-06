// GPU 4K 精调第二轮：更强平滑/面积过滤/摩尔纹抑制，平衡漏检与误检
import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);

import { GpuEngine } from '../src/gpu/engine';
import { COLOR_PRESETS, type DetectParams, type PreprocessParams } from '../src/core/types';
import { DEFAULT_PANEL, makeCameraParams } from '../src/core/model';
import { buildKpiSuite } from '../src/core/generate';
import { matchDetections, computeMetrics } from '../src/core/evaluate';

const gpu = create([]);
const engine = await GpuEngine.create(gpu as unknown as GPU, 'dawn');
const panel = DEFAULT_PANEL();
const suite = buildKpiSuite(panel, 45017);
const cam = makeCameraParams('4k', 45017);
const preset = COLOR_PRESETS[0];
const prep: PreprocessParams = { ffcStrength: 1, moireEnabled: true, moireSigma: 1.5 };

const cap = await engine.capture({ panel, defects: suite.defects, cam, prep, grayCode: 128, preset });
console.log(`4K capture ${cap.captureMs.toFixed(0)}ms`);

interface Row { tag: string; miss: number; fp: number; ms: number }
const rows: Row[] = [];
for (const bg of [60, 90]) {
  for (const smooth of [1.4, 2.0]) {
    for (const k of [2.6, 2.9, 3.2]) {
      for (const minArea of [10, 18]) {
        const params: DetectParams = {
          bgSigma: bg, thresholdSigma: k, diffSmoothSigma: smooth,
          polarity: 'both', minAreaPx: minArea, maxAreaPx: 0,
          minLengthPx: 0, maxLengthPx: 0, mergeGapPx: 4,
        };
        const det = await engine.detect(params);
        const m = matchDetections(det.components, suite.defects, cap.geometry, cap.width, cap.height);
        rows.push({ tag: `bg=${bg} sm=${smooth} k=${k} minA=${minArea}`, miss: m.missedTruthIds.length, fp: m.falsePositiveComponentIds.length, ms: det.detectMs });
      }
    }
  }
}
rows.sort((a, b) => a.miss - b.miss || a.fp - b.fp);
for (const r of rows.slice(0, 20)) console.log(`${r.tag}: miss=${r.miss}/60 FP=${r.fp} detect=${r.ms.toFixed(0)}ms`);
engine.dispose();
process.exit(0);
