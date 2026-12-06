// 调试：打印成像各阶段统计 + 阈值扫描匹配情况
import { COLOR_PRESETS, DEFAULT_PREPROCESS_PARAMS, DEFAULT_DETECT_PARAMS, type DetectParams } from '../src/core/types';
import { DEFAULT_PANEL, makeCameraParams } from '../src/core/model';
import { buildAcceptanceSet } from '../src/core/generate';
import { captureCPU, blurGray, analyzeDiff } from '../src/core/pipeline-cpu';
import { matchDetections } from '../src/core/evaluate';

const panel = DEFAULT_PANEL();
const set = buildAcceptanceSet(panel, 45017);
const cam = makeCameraParams('1080p', 45017);
const preset = COLOR_PRESETS[0];
const prep = DEFAULT_PREPROCESS_PARAMS;

const t0 = performance.now();
const frame = captureCPU({ panel, defects: set.defects, cam, prep, grayCode: 128, preset, supersample: 6 });
console.log('capture ms', (performance.now() - t0).toFixed(0));
const { width: w, height: h } = frame;

function st(name: string, a: Float32Array, channels = 1) {
  let mn = Infinity, mx = -Infinity, sum = 0, sum2 = 0, n = a.length / channels;
  for (let i = 0; i < a.length; i++) { const v = a[i]; if (v < mn) mn = v; if (v > mx) mx = v; sum += v; sum2 += v * v; }
  const mean = sum / a.length;
  const std = Math.sqrt(Math.max(0, sum2 / a.length - mean * mean));
  console.log(`${name}: min=${mn.toFixed(4)} max=${mx.toFixed(4)} mean=${mean.toFixed(4)} std=${std.toFixed(4)}`);
}
st('sceneRGB(R)', frame.sceneRGB, 3);
st('rawRGB', frame.rawRGB, 3);
st('procRGB', frame.procRGB, 3);
st('gray', frame.gray);
st('flatG', frame.flatG);

const bg = blurGray(frame.gray, w, h, DEFAULT_DETECT_PARAMS.bgSigma);
const diff = new Float32Array(w * h);
for (let i = 0; i < w * h; i++) diff[i] = frame.gray[i] - bg[i];
st('bg', bg);
st('diff', diff);

for (const k of [2.0, 2.5, 3.0, 3.5, 4.0, 4.5]) {
  const params: DetectParams = { ...DEFAULT_DETECT_PARAMS, thresholdSigma: k, minAreaPx: 2 };
  const r = analyzeDiff(diff, w, h, params);
  const m = matchDetections(r.components, set.defects, frame.geometry, w, h);
  const miss = m.missedTruthIds.length;
  console.log(`k=${k}: sigma=${r.sigma.toFixed(5)} T=${r.threshold.toFixed(5)} maskPx=${r.mask.reduce((s, v) => s + v, 0)} comps=${r.components.length} matched=${m.matches.length} miss=${miss} FP=${m.falsePositiveComponentIds.length} analyze=${r.analyzeMs.toFixed(0)}ms`);
}

// 看看最强的几个漏检真值处的 diff 峰值
{
  const params: DetectParams = { ...DEFAULT_DETECT_PARAMS, thresholdSigma: 3.0, minAreaPx: 2 };
  const r = analyzeDiff(diff, w, h, params);
  const m = matchDetections(r.components, set.defects, frame.geometry, w, h);
  const missed = set.defects.filter((d) => m.missedTruthIds.includes(d.id));
  console.log('missed at k=3:', missed.map((d) => `${d.id}:${d.kind[0]}${d.polarity[0]}δ${d.ampCode}${d.wMm.toFixed(1)}`).join(' '));
}
process.exit(0);
