/** 绝对残差阈值标定(快速 6 试验) */
import { defaultPanels, defaultDetect } from '../core/defaults';
import { generateBenchmarkTrials } from '../core/generator';
import { captureCpu } from '../core/pipeline-cpu';
import { computeResiduals, detectFromMaps } from '../core/detect';

const panels = defaultPanels();
const all = generateBenchmarkTrials(panels, 45017);
const trials = [
  all.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 64)!,
  all.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 32)!,
  all.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 255)!,
  all.find((t) => t.panel.id === 'panel-fhd-diamond' && t.gray === 64)!,
  all.find((t) => t.panel.id === 'panel-2k-stripe' && t.gray === 128)!,
  all.find((t) => t.panel.id === 'panel-2k-stripe' && t.gray === 32)!,
];
const base = defaultDetect();

for (const bg of [96, 140, 200]) {
  const cache = new Map<string, { diff: Float32Array; score: Float32Array }>();
  for (const t of trials) {
    const out = captureCpu(t);
    cache.set(t.id, computeResiduals(out.corrected, t.imaging.camW, t.imaging.camH, bg));
  }
  console.log(`\n===== bgSigma=${bg} (绝对阈值, 无自适应) =====`);
  for (const th of [0.0018, 0.0022, 0.0026, 0.003, 0.0035, 0.004, 0.005]) {
    let fn = 0, n = 0, fp = 0;
    const perGray: Record<number, [number, number]> = {};
    for (const t of trials) {
      const r = detectFromMaps(cache.get(t.id)!, t, { ...base, thresholdMode: 'absolute', threshold: th, adaptiveK: 0, minArea: 12 });
      fn += r.fn; n += t.defects.length; fp += r.fp;
      const g = perGray[t.gray] ?? [0, 0];
      g[0] += t.defects.length; g[1] += r.fn; perGray[t.gray] = g;
    }
    const pg = Object.entries(perGray).map(([g, [nn, ff]]) => `g${g}:${ff}/${nn}`).join(' ');
    console.log(`  thAbs=${th.toFixed(4)} miss=${(100 * fn / n).toFixed(2).padStart(6)}% FN=${String(fn).padStart(2)} FP=${String(fp).padStart(4)}  [${pg}]`);
  }
  console.log(`  --- 自适应 k(地板0.002) ---`);
  for (const k of [3, 4, 5]) {
    let fn = 0, n = 0, fp = 0;
    for (const t of trials) {
      const r = detectFromMaps(cache.get(t.id)!, t, { ...base, thresholdMode: 'absolute', threshold: 0.002, adaptiveK: k, minArea: 12 });
      fn += r.fn; n += t.defects.length; fp += r.fp;
    }
    console.log(`  k=${k} miss=${(100 * fn / n).toFixed(2)}% FN=${fn} FP=${fp}`);
  }
}
