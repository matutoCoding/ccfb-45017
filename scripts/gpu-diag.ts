// 诊断 persistent miss：检查真值位置的 diff 峰值与附近组件
import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);
import { GpuEngine } from '../src/gpu/engine';
import { COLOR_PRESETS, type DetectParams, type PreprocessParams } from '../src/core/types';
import { DEFAULT_PANEL, makeCameraParams } from '../src/core/model';
import { buildKpiSuite } from '../src/core/generate';
import { truthGatePx } from '../src/core/evaluate';

const gpu = create([]);
const engine = await GpuEngine.create(gpu as unknown as GPU, 'dawn');
const panel = DEFAULT_PANEL();
const suite = buildKpiSuite(panel, 45017);
const cam = makeCameraParams('4k', 45017);
const prep: PreprocessParams = { ffcStrength: 1, moireEnabled: true, moireSigma: 0.9 };
const params: DetectParams = { bgSigma: 60, thresholdSigma: 2.9, diffSmoothSigma: 1.0, polarity: 'both', minAreaPx: 8, maxAreaPx: 0, minLengthPx: 0, maxLengthPx: 0, mergeGapPx: 3 };

const cap = await engine.capture({ panel, defects: suite.defects, cam, prep, grayCode: 128, preset: COLOR_PRESETS[0] });
const det = await engine.detect(params);
const { width: w, height: h } = cap;
console.log('sigma', det.sigma, 'threshold', det.threshold, 'components', det.components.length);

const targets = ['kpi-0004', 'kpi-0001'];
for (const tid of targets) {
  const d = suite.defects.find((q) => q.id === tid)!;
  const g = truthGatePx(d, cap.geometry, 3);
  const tx = w / 2 + g.cx, ty = h / 2 + g.cy;
  console.log(`\n== ${tid} ${d.kind}/${d.polarity} amp=${d.ampCode} size=${d.wMm}x${d.hMm}mm at mm(${d.cxMm},${d.cyMm}) -> px(${tx.toFixed(1)},${ty.toFixed(1)}) gate hx=${g.hx.toFixed(1)} hy=${g.hy.toFixed(1)}`);
  // diff 窗口极值
  let maxD = -9, minD = 9, atMax = '', atMin = '';
  const R = 18;
  for (let y = Math.max(0, Math.floor(ty - R)); y <= Math.min(h - 1, Math.ceil(ty + R)); y++) {
    for (let x = Math.max(0, Math.floor(tx - R)); x <= Math.min(w - 1, Math.ceil(tx + R)); x++) {
      const v = det.diff[y * w + x];
      if (v > maxD) { maxD = v; atMax = `(${x},${y})`; }
      if (v < minD) { minD = v; atMin = `(${x},${y})`; }
    }
  }
  console.log(`  diff window: max=${maxD.toFixed(5)}@${atMax} min=${minD.toFixed(5)}@${atMin} center=${det.diff[Math.round(ty) * w + Math.round(tx)].toFixed(5)} threshold=${det.threshold.toFixed(5)}`);
  // 附近组件
  const near = det.components.filter((c) => Math.abs(c.cx - tx) < g.hx + 12 && Math.abs(c.cy - ty) < g.hy + 12);
  for (const c of near) {
    const dx = (c.cx - tx).toFixed(1), dy = (c.cy - ty).toFixed(1);
    console.log(`  comp#${c.id} ${c.polarity} center(${c.cx.toFixed(1)},${c.cy.toFixed(1)}) bbox[${c.x0},${c.y0}-${c.x1},${c.y1}] area=${c.areaPx} mean=${c.meanDiff.toFixed(5)} peak=${c.peakDiff.toFixed(5)} dist=(${dx},${dy})`);
  }
  if (!near.length) console.log('  附近无组件');
}
engine.dispose();
process.exit(0);
