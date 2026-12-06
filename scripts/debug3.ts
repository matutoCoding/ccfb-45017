// 调试3：解析亚像素积分 + 全参数寻优（1080p 验收 seed）
import { COLOR_PRESETS, DEFAULT_PREPROCESS_PARAMS, DEFAULT_DETECT_PARAMS, type DetectParams } from '../src/core/types';
import { DEFAULT_PANEL, makeCameraParams } from '../src/core/model';
import { buildAcceptanceSet } from '../src/core/generate';
import { captureCPU, blurGray, analyzeDiff } from '../src/core/pipeline-cpu';
import { matchDetections } from '../src/core/evaluate';

const panel = DEFAULT_PANEL();
const set = buildAcceptanceSet(panel, 45017);
const cam = makeCameraParams('1080p', 45017);
const preset = COLOR_PRESETS[0];

const tCap = performance.now();
const frame = captureCPU({ panel, defects: set.defects, cam, prep: DEFAULT_PREPROCESS_PARAMS, grayCode: 128, preset });
console.log('analytic capture ms', (performance.now() - tCap).toFixed(0));
const w = frame.width, h = frame.height;
function st(name: string, a: Float32Array) {
  let mn = Infinity, mx = -Infinity, sum = 0;
  for (const v of a) { if (v < mn) mn = v; if (v > mx) mx = v; sum += v; }
  console.log(`${name}: min=${mn.toFixed(4)} max=${mx.toFixed(4)} mean=${(sum / a.length).toFixed(4)}`);
}
st('gray', frame.gray);

const diffsByBg = new Map<number, Float32Array>();
for (const bgSig of [18, 30, 48, 70]) {
  const bg = blurGray(frame.gray, w, h, bgSig);
  const d0 = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d0[i] = frame.gray[i] - bg[i];
  const d = blurGray(d0, w, h, 1.0); // 固定匹配平滑
  diffsByBg.set(bgSig, d);
  st(`diff bg=${bgSig} smooth1`, d);
}

let best = { miss: 999, fp: 999, tag: '' };
for (const bgSig of [18, 30, 48, 70]) {
  const diff = diffsByBg.get(bgSig)!;
  for (const k of [2.8, 3.2, 3.6, 4.0]) {
    for (const minArea of [4, 8, 15]) {
      const params: DetectParams = { ...DEFAULT_DETECT_PARAMS, bgSigma: bgSig, diffSmoothSigma: 1.0, thresholdSigma: k, minAreaPx: minArea, mergeGapPx: 3 };
      const r = analyzeDiff(diff, w, h, params);
      const m = matchDetections(r.components, set.defects, frame.geometry, w, h);
      const tag = `bg=${bgSig} k=${k} minA=${minArea}`;
      console.log(`${tag}: miss=${m.missedTruthIds.length}/48 FP=${m.falsePositiveComponentIds.length} comps=${r.components.length} sigma=${r.sigma.toFixed(5)}`);
      // 评分：漏检权重最高，其次 FP
      const score = m.missedTruthIds.length * 100 + m.falsePositiveComponentIds.length;
      if (score < best.miss * 100 + best.fp) best = { miss: m.missedTruthIds.length, fp: m.falsePositiveComponentIds.length, tag };
    }
  }
}
console.log('BEST', JSON.stringify(best));
process.exit(0);
