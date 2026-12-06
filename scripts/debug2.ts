// 调试2：差分平滑（匹配滤波）+ 阈值 + 面积过滤 的参数寻优
import { COLOR_PRESETS, DEFAULT_PREPROCESS_PARAMS, DEFAULT_DETECT_PARAMS, type DetectParams } from '../src/core/types';
import { DEFAULT_PANEL, makeCameraParams } from '../src/core/model';
import { buildAcceptanceSet } from '../src/core/generate';
import { captureCPU, blurGray, analyzeDiff } from '../src/core/pipeline-cpu';
import { matchDetections } from '../src/core/evaluate';

const panel = DEFAULT_PANEL();
const set = buildAcceptanceSet(panel, 45017);
const cam = makeCameraParams('1080p', 45017);
const preset = COLOR_PRESETS[0];

const frame = captureCPU({ panel, defects: set.defects, cam, prep: DEFAULT_PREPROCESS_PARAMS, grayCode: 128, preset, supersample: 6 });
const w = frame.width, h = frame.height;
const bg = blurGray(frame.gray, w, h, 22);
const diff0 = new Float32Array(w * h);
for (let i = 0; i < w * h; i++) diff0[i] = frame.gray[i] - bg[i];

for (const smooth of [0, 0.8, 1.2, 1.8]) {
  const diff = smooth > 0.02 ? blurGray(diff0, w, h, smooth) : diff0;
  for (const k of [2.6, 3.0, 3.4, 3.8]) {
    for (const minArea of [3, 8, 15]) {
      const params: DetectParams = { ...DEFAULT_DETECT_PARAMS, thresholdSigma: k, minAreaPx: minArea, mergeGapPx: 3 };
      const r = analyzeDiff(diff, w, h, params);
      const m = matchDetections(r.components, set.defects, frame.geometry, w, h);
      console.log(`smooth=${smooth} k=${k} minArea=${minArea}: miss=${m.missedTruthIds.length}/48 FP=${m.falsePositiveComponentIds.length} comps=${r.components.length} sigma=${r.sigma.toFixed(5)}`);
    }
  }
}
process.exit(0);
