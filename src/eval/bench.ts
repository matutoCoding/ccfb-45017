/**
 * Node 基准/验收脚本(rolldown 打包后运行):
 *   npm run eval         —— 全量 30 试验(3 面板 × 2 缺陷组 × 5 灰阶)
 *   npm run eval:quick   —— 6 个代表试验
 * 验证: 默认参数漏检率 <2%、4K 检测耗时 <1s(CPU 参考口径; GPU 口径见 gpu-smoke)。
 * 输出 bench-report.json。
 */
import { writeFileSync } from 'node:fs';
import { defaultPanels, defaultDetect, ABS_THRESHOLD_SWEEP } from '../core/defaults';
import { generateBenchmarkTrials } from '../core/generator';
import { CpuBackend, captureCpu } from '../core/pipeline-cpu';
import { computeResiduals, detectFromMaps } from '../core/detect';
import { runEvaluation } from '../core/eval';
import type { Trial } from '../core/types';

const quick = process.argv.includes('quick');
const panels = defaultPanels();
const allTrials = generateBenchmarkTrials(panels, 45017);
const trials: Trial[] = quick
  ? [
      allTrials.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 64)!,
      allTrials.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 32)!,
      allTrials.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 255)!,
      allTrials.find((t) => t.panel.id === 'panel-fhd-diamond' && t.gray === 64)!,
      allTrials.find((t) => t.panel.id === 'panel-2k-stripe' && t.gray === 128)!,
      allTrials.find((t) => t.panel.id === 'panel-2k-stripe' && t.gray === 32)!,
    ]
  : allTrials;

const backend = new CpuBackend();
const params = defaultDetect();

function f(n: number, d = 2) { return n.toFixed(d); }

async function main() {
  console.log(`=== OLED Mura 验收基准 (${quick ? 'quick 6' : `full ${trials.length}`} trials, CPU 参考管线) ===`);
  console.log(`面板: ${panels.map((p) => `${p.id} ${p.resW}x${p.resH} ${p.layout}`).join(' | ')}`);
  console.log(`默认检测: mode=${params.thresholdMode} T=${params.threshold} bgSigma=${params.bgSigma} minArea=${params.minArea} adaptiveK=${params.adaptiveK}`);

  // 单张 4K 端到端计时(成像 + 残差 + 检测)
  const t4k = allTrials.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 128)!;
  const out = captureCpu(t4k);
  let t = performance.now();
  const maps = computeResiduals(out.corrected, out.width, out.height, params.bgSigma);
  const scoreMs = performance.now() - t;
  const res4k = detectFromMaps(maps, t4k, params, { background: scoreMs }, 'cpu');
  console.log(`\n[4K 单张 ${t4k.imaging.camW}x${t4k.imaging.camH}] 成像=${f(out.imagingMs, 0)}ms 背景差分=${f(scoreMs, 0)}ms 检测(阈值+CC)=${f(res4k.timingMs.total, 0)}ms`);
  console.log(`  真值=${t4k.defects.length} TP=${res4k.tp} FN=${res4k.fn} FP=${res4k.fp} 组件=${res4k.components.length} 生效阈值=${res4k.effThreshold?.toFixed(5)}`);
  console.log(`  漏检: ${res4k.missedTruthIds.join(', ') || '无'}`);

  // 全量评估 + 绝对阈值曲线
  const t0 = performance.now();
  const result = await runEvaluation(trials, backend, params, {
    thresholds: ABS_THRESHOLD_SWEEP,
    onProgress: (p) => { if (p.done % 5 === 0 || p.done === p.total) console.log(`  [${p.done}/${p.total}] ${p.message}`); },
  });
  console.log(`\n=== 默认参数结果 (评估耗时 ${f((performance.now() - t0) / 1000, 1)}s) ===`);
  console.log(`真值实例=${result.summary.totalTruth} 漏检=${result.summary.totalMiss} 漏检率=${(result.summary.missRate * 100).toFixed(2)}% (目标<2%)`);
  console.log(`总误检组件=${result.summary.totalFp}  4K最大检测耗时=${f(result.summary.maxDetectMs4k, 0)}ms (CPU 口径; GPU 见应用/冒烟)`);
  console.log(`达标: 漏检<2% => ${result.summary.meetsMissTarget} ; 4K<1s(CPU) => ${result.summary.meetsTimeTarget}`);

  console.log('\n按灰阶:');
  const byGray = new Map<number, { n: number; fn: number; fp: number }>();
  for (const r of result.records) {
    const g = byGray.get(r.gray) ?? { n: 0, fn: 0, fp: 0 };
    g.n += r.nTruth; g.fn += r.fn; g.fp += r.fp; byGray.set(r.gray, g);
  }
  for (const [g, v] of [...byGray].sort((a, b) => a[0] - b[0])) {
    console.log(`  gray=${String(g).padStart(3)} 真值=${String(v.n).padStart(3)} 漏检=${String(v.fn).padStart(2)} 漏检率=${(100 * v.fn / v.n).toFixed(2).padStart(6)}% FP=${v.fp}`);
  }
  console.log('按类型:');
  for (const ty of ['point', 'line', 'block'] as const) {
    let n = 0, m = 0;
    for (const r of result.records) { n += r.byType[ty].n; m += r.byType[ty].missed; }
    console.log(`  ${ty.padEnd(5)} 真值=${String(n).padStart(3)} 漏检=${String(m).padStart(2)} (${n ? (100 * m / n).toFixed(2) : '0'}%)`);
  }
  console.log('\n绝对阈值扫描曲线:');
  for (const s of result.sweep) {
    console.log(`  T=${s.threshold.toFixed(4)} (${(s.threshold * 255).toFixed(1)} 级) 漏检率=${(s.missRate * 100).toFixed(2).padStart(6)}% FN=${String(s.fn).padStart(3)} FP=${String(s.fpTotal).padStart(5)}`);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    mode: quick ? 'quick' : 'full',
    params,
    summary: result.summary,
    sweep: result.sweep,
    records: result.records,
  };
  writeFileSync('bench-report.json', JSON.stringify(report, null, 2), 'utf8');
  console.log('\n报告已写入 bench-report.json');

  if (!result.summary.meetsMissTarget) process.exitCode = 2;
}

main().catch((e) => { console.error(e); process.exit(1); });
