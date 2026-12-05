/** 阈值 × 最小面积联合标定(6 代表试验, 绝对残差) */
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

for (const bg of [120, 160]) {
  const cache = new Map<string, { diff: Float32Array; score: Float32Array }>();
  for (const t of trials) {
    const out = captureCpu(t);
    cache.set(t.id, computeResiduals(out.corrected, t.imaging.camW, t.imaging.camH, bg));
  }
  console.log(`\n===== bg=${bg} =====`);
  console.log('th     minArea  miss%   FN  FP    perTrialFP');
  for (const th of [0.0024, 0.0028, 0.0032, 0.0038]) {
    for (const minArea of [12, 24, 40, 64]) {
      let fn = 0, n = 0, fp = 0;
      const per: string[] = [];
      for (const t of trials) {
        const r = detectFromMaps(cache.get(t.id)!, t, {
          ...base, thresholdMode: 'absolute', threshold: th, adaptiveK: 0, minArea,
        });
        fn += r.fn; n += t.defects.length; fp += r.fp;
        per.push(`${r.fp}`);
      }
      console.log(`${th.toFixed(4)}  ${String(minArea).padStart(4)}   ${(100 * fn / n).toFixed(2).padStart(6)}  ${String(fn).padStart(2)}  ${String(fp).padStart(4)}  [${per.join(',')}]`);
    }
  }
}
