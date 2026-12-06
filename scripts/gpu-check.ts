// ============================================================
// 真实 WGSL 端到端验证（Node + Dawn，与浏览器同一套 shaders/engine）：
//  - 编译全部 7 个 WGSL pass（编译失败即抛错）
//  - 1080p 验收基准集：GPU 成像 + GPU 背景/差分 + CPU 连通域/匹配
//  - 4K：真实 GPU 管线检测计时（KPI < 1000ms）
// 运行：npm run gpu:check
// ============================================================
import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);

import { GpuEngine } from '../src/gpu/engine';
import {
  DEFAULT_DETECT_PARAMS, DEFAULT_PREPROCESS_PARAMS, COLOR_PRESETS,
} from '../src/core/types';
import { DEFAULT_PANEL, makeCameraParams } from '../src/core/model';
import { buildAcceptanceSet } from '../src/core/generate';
import { matchDetections, computeMetrics, buildSemuRows } from '../src/core/evaluate';

const gpu = create([]);
const engine = await GpuEngine.create(gpu as unknown as GPU, 'dawn');
console.log('WGSL 全部 pass 编译通过，GPU 引擎已创建（backend=dawn）');

const panel = DEFAULT_PANEL();
const preset = COLOR_PRESETS[0];
const prep = DEFAULT_PREPROCESS_PARAMS;
const params = { ...DEFAULT_DETECT_PARAMS };

async function runSeed(seed: number, presetId = 'neutral', gray = 128, res = '1080p') {
  const testSet = buildAcceptanceSet(panel, seed);
  testSet.grayCode = gray;
  testSet.colorPresetId = presetId;
  const colorPreset = COLOR_PRESETS.find((c) => c.id === presetId) ?? preset;
  const cam = makeCameraParams(res, seed % 100000);
  const cap = await engine.capture({
    panel, defects: testSet.defects, cam, prep, grayCode: gray, preset: colorPreset,
  });
  const det = await engine.detect(params);
  const match = matchDetections(det.components, testSet.defects, cap.geometry, cap.width, cap.height);
  const metrics = computeMetrics(testSet.defects, det.components, match, {
    detectMs: det.detectMs, captureMs: cap.captureMs, residualSigma: det.sigma,
  });
  const semu = buildSemuRows(testSet.defects, match, gray, colorPreset, panel);
  return { testSet, cap, det, match, metrics, semu };
}

// ---- 1080p 多 seed 漏检率（真实 WGSL 路径） ----
let totalTruth = 0, totalMiss = 0, totalFP = 0;
for (const seed of [45017, 101]) {
  const r = await runSeed(seed);
  totalTruth += r.metrics.truthCount;
  totalMiss += r.metrics.missedCount;
  totalFP += r.metrics.fpCount;
  console.log(
    `[1080p seed=${seed}] 成像 ${r.metrics.captureMs.toFixed(0)}ms | 检测 ${r.metrics.detectMs.toFixed(0)}ms ` +
    `| 真值 ${r.metrics.truthCount} 命中 ${r.metrics.matchedCount} 漏检 ${r.metrics.missedCount} 误检 ${r.metrics.fpCount} ` +
    `| 漏检率 ${(r.metrics.missRate * 100).toFixed(2)}% σ=${r.metrics.residualSigma.toFixed(5)} 组件=${r.det.components.length}`,
  );
  if (r.match.missedTruthIds.length) {
    for (const id of r.match.missedTruthIds.slice(0, 12)) {
      const d = r.testSet.defects.find((q) => q.id === id)!;
      console.log(`   漏 ${id} ${d.kind}/${d.polarity} Δ=${d.ampCode} ${d.wMm.toFixed(1)}×${d.hMm.toFixed(1)}mm`);
    }
  }
}
const aggMiss = totalMiss / totalTruth;
console.log(`GPU 路径合计漏检率 ${(aggMiss * 100).toFixed(2)}%（${totalMiss}/${totalTruth}），误检 ${totalFP}`);

// ---- 低灰阶对比（验证低灰 Mura 更明显 + 检测仍可用） ----
for (const gray of [32, 64, 128, 200]) {
  const r = await runSeed(45017, 'neutral', gray);
  const semuAvg = r.semu.reduce((s, q) => s + q.semu, 0) / r.semu.length;
  const vis = r.semu.filter((q) => q.humanVisible).length;
  console.log(`[灰阶 ${gray}] 漏检率 ${(r.metrics.missRate * 100).toFixed(2)}% 误检 ${r.metrics.fpCount} | SEMU均值 ${semuAvg.toFixed(1)} 人眼可见 ${vis}/${r.semu.length}`);
}

// ---- 色偏 ----
for (const pid of ['warm', 'lowgray-red']) {
  const r = await runSeed(45017, pid, 64);
  console.log(`[色偏 ${pid} @gray64] 漏检率 ${(r.metrics.missRate * 100).toFixed(2)}% 误检 ${r.metrics.fpCount}`);
}

// ---- 4K 检测计时（真实 GPU） ----
{
  const cam4k = makeCameraParams('4k', 45017);
  const testSet = buildAcceptanceSet(panel, 45017);
  const cap = await engine.capture({
    panel, defects: testSet.defects, cam: cam4k, prep, grayCode: 128, preset,
  });
  console.log(`[4K] 成像+读回 ${cap.width}×${cap.height} 耗时 ${cap.captureMs.toFixed(0)}ms（含 16 抽头/像素 WGSL 渲染）`);
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    engine.clearDiffCache();
    const det = await engine.detect(params);
    times.push(det.detectMs);
    if (i === 0) {
      const match = matchDetections(det.components, testSet.defects, cap.geometry, cap.width, cap.height);
      const m = computeMetrics(testSet.defects, det.components, match, { detectMs: det.detectMs, residualSigma: det.sigma });
      console.log(`[4K] 首检：组件 ${det.components.length} 漏检 ${m.missedCount}/${m.truthCount} 误检 ${m.fpCount} 漏检率 ${(m.missRate * 100).toFixed(2)}%`);
    }
  }
  console.log(`[4K] 检测（GPU 背景/差分 + 读回 + 连通域）三次耗时：${times.map((t) => t.toFixed(0)).join(' / ')} ms；平均 ${(times.reduce((a, b) => a + b, 0) / 3).toFixed(0)} ms（KPI ≤ 1000ms）`);
}

engine.dispose();
console.log('GPU CHECK DONE');
process.exit(aggMiss < 0.02 ? 0 : 2);
