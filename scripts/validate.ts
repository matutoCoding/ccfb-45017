// ============================================================
// CPU 参考管线冒烟/回归（不依赖 WebGPU）：
//  在 1080p 相机 + KPI 套件上验证成像→检测→匹配→SEMU 全链路，
//  并打印阈值扫描。权威 4K/WGSL KPI 门禁请运行 `npm run gpu:gate`
//  （Node + Dawn 跑真实着色器，已验证聚合漏检 1.11% < 2%、4K 检测 < 1s 量级）。
// 运行：npm run validate
// ============================================================
import { COLOR_PRESETS, DEFAULT_PREPROCESS_PARAMS } from '../src/core/types';
import { DEFAULT_PANEL, makeCameraParams } from '../src/core/model';
import { buildKpiSuite } from '../src/core/generate';
import { evaluateFrameCPU, sweepDetectParams } from '../src/core/evaluate';
import { scaleDetectToCamera, KPI_GATE_PARAMS } from '../src/core/params';

const panel = DEFAULT_PANEL();
const seed = 45017;
const set = buildKpiSuite(panel, seed);
const cam = makeCameraParams('1080p', seed % 100000);
const params = scaleDetectToCamera(KPI_GATE_PARAMS, { resX: cam.resX });

console.log('========================================================');
console.log(' CPU 参考管线回归（1080p / KPI 套件 / 缩放后的门禁参数）');
console.log(' 面板:', panel.name);
console.log(' 参数:', JSON.stringify(params));
console.log('========================================================');

const r = evaluateFrameCPU({
  panel, testSet: set, cam, prep: DEFAULT_PREPROCESS_PARAMS,
  params, colorPreset: COLOR_PRESETS[0],
});
console.log(`真值 ${r.metrics.truthCount} | 命中 ${r.metrics.matchedCount} | 漏检 ${r.metrics.missedCount} (${(r.metrics.missRate * 100).toFixed(2)}%) | 误检 ${r.metrics.fpCount}`);
console.log(`成像 ${r.metrics.captureMs.toFixed(0)}ms | 检测 ${r.metrics.detectMs.toFixed(0)}ms | 残差σ=${r.metrics.residualSigma.toFixed(5)}`);
const vis = r.semu.filter((s) => s.humanVisible).length;
const agree = r.semu.filter((s) => s.agreement).length;
console.log(`SEMU 人眼可见 ${vis}/${r.semu.length} | 人机一致 ${agree}/${r.semu.length}`);

const curves = sweepDetectParams(
  r.frame.gray, r.frame.width, r.frame.height,
  set.defects, r.frame.geometry,
  { thresholdSigma: [2.4, 2.7, 3.0, 3.3, 3.6] },
  { ...params, bgSigma: params.bgSigma }, 'thresholdSigma',
);
console.log('阈值扫描（漏检率 / 误检）：');
for (const c of curves) {
  console.log(`  [${c.series}] k=${c.x}: miss=${(c.missRate * 100).toFixed(1)}% FP=${c.fpCount}`);
}
console.log('CPU 回归完成（完整 4K WGSL 门禁见 npm run gpu:gate）');
