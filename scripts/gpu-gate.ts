// 最终 KPI 门禁：锁定默认参数 × 3 个种子 × 60 真值，真实 WGSL 4K 路径
import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);

import { GpuEngine } from '../src/gpu/engine';
import { COLOR_PRESETS, type DetectParams, type PreprocessParams } from '../src/core/types';
import { DEFAULT_PANEL, makeCameraParams } from '../src/core/model';
import { buildKpiSuite } from '../src/core/generate';
import { matchDetections, computeMetrics } from '../src/core/evaluate';
import { KPI_GATE_PARAMS } from '../src/core/params';

const gpu = create([]);
const engine = await GpuEngine.create(gpu as unknown as GPU, 'dawn');
const panel = DEFAULT_PANEL();
const preset = COLOR_PRESETS[0];
const prep: PreprocessParams = { ffcStrength: 1, moireEnabled: true, moireSigma: 0.9 };
const LOCK: DetectParams = { ...KPI_GATE_PARAMS };

let totalTruth = 0, totalMiss = 0, totalFP = 0;
const detectTimes: number[] = [];
for (const seed of [45017, 7, 99]) {
  const suite = buildKpiSuite(panel, seed);
  const cam = makeCameraParams('4k', seed % 100000);
  const cap = await engine.capture({ panel, defects: suite.defects, cam, prep, grayCode: 128, preset });
  const det = await engine.detect(LOCK);
  detectTimes.push(det.detectMs);
  const m = matchDetections(det.components, suite.defects, cap.geometry, cap.width, cap.height);
  const metrics = computeMetrics(suite.defects, det.components, m, { detectMs: det.detectMs, residualSigma: det.sigma });
  totalTruth += metrics.truthCount; totalMiss += metrics.missedCount; totalFP += metrics.fpCount;
  console.log(`seed=${seed}: miss=${metrics.missedCount}/60 FP=${metrics.fpCount} comps=${det.components.length} detect=${det.detectMs.toFixed(0)}ms capture=${cap.captureMs.toFixed(0)}ms σ=${det.sigma.toFixed(5)}`);
  for (const id of m.missedTruthIds) {
    const d = suite.defects.find((q) => q.id === id)!;
    console.log(`   漏 ${id} ${d.kind}/${d.polarity} Δ=${d.ampCode} ${d.wMm.toFixed(1)}×${d.hMm.toFixed(1)}mm @(${d.cxMm.toFixed(0)},${d.cyMm.toFixed(0)})`);
  }
  // FP 面积分布
  const fpComps = det.components.filter((c) => m.falsePositiveComponentIds.includes(c.id));
  const areas = fpComps.map((c) => c.areaPx).sort((a, b) => a - b);
  if (areas.length) console.log(`   FP 面积分位 min=${areas[0]} p50=${areas[Math.floor(areas.length / 2)]} max=${areas[areas.length - 1]}；FP 长边中位=${fpComps.map((c) => Math.max(c.wPx, c.hPx)).sort((a, b) => a - b)[Math.floor(fpComps.length / 2)]}px`);
}
console.log(`AGG: ${totalMiss}/${totalTruth} = ${(totalMiss / totalTruth * 100).toFixed(2)}% miss; total FP=${totalFP}; detect times ${detectTimes.map((t) => t.toFixed(0)).join('/')}ms`);
engine.dispose();
process.exit(totalMiss / totalTruth < 0.02 ? 0 : 2);
