// ============================================================
// 评估：真值-检测匹配、漏检/误检/精确率/召回率、SEMU 人眼对比、
// 参数扫描曲线。浏览器统计页与 Node 验收脚本共用。
// ============================================================
import type {
  CurvePoint, DefectInstance, DetectedComponent, FrameMetrics,
  MatchResult, PanelSpec, SemuResult, DetectParams, ColorPreset, TestSet,
} from './types';
import { evaluateSemu, cameraGeometry, type CameraGeometry } from './model';
import { detectCPU, captureCPU, type CpuFrame, type DetectionOutput } from './pipeline-cpu';

/** 真值缺陷在相机像素坐标系下的包围门限（含 PSF 展宽与容差） */
export function truthGatePx(def: DefectInstance, geom: CameraGeometry, psfPad = 3): {
  cx: number; cy: number; hx: number; hy: number;
} {
  const cx = (def.cxMm / geom.mmPerPx); // 相对画面中心的像素偏移（画面中心 = W/2）
  const cy = (def.cyMm / geom.mmPerPx);
  const a = (def.angleDeg * Math.PI) / 180;
  const ca = Math.abs(Math.cos(a)), sa = Math.abs(Math.sin(a));
  const hx = (ca * def.wMm / 2 + sa * def.hMm / 2) / geom.mmPerPx + geom.psfSigmaPx * 2 + psfPad;
  const hy = (sa * def.wMm / 2 + ca * def.hMm / 2) / geom.mmPerPx + geom.psfSigmaPx * 2 + psfPad;
  return { cx, cy, hx, hy };
}

/** 贪心最近中心匹配（同极性优先），返回匹配结果 */
export function matchDetections(
  components: DetectedComponent[],
  defects: DefectInstance[],
  geom: CameraGeometry,
  frameW: number, frameH: number,
): MatchResult {
  const gates = defects.map((d) => truthGatePx(d, geom));
  // 候选对：组件中心落在真值门限内
  interface Cand { ti: number; ci: number; dist: number; }
  const cands: Cand[] = [];
  for (let ti = 0; ti < defects.length; ti++) {
    const g = gates[ti];
    const tx = frameW / 2 + g.cx;
    const ty = frameH / 2 + g.cy;
    for (const comp of components) {
      if (comp.polarity !== defects[ti].polarity) continue;
      const dx = comp.cx - tx, dy = comp.cy - ty;
      if (Math.abs(dx) <= g.hx && Math.abs(dy) <= g.hy) {
        cands.push({ ti, ci: comp.id - 1, dist: Math.hypot(dx, dy) });
      }
    }
  }
  cands.sort((a, b) => a.dist - b.dist);
  const usedTruth = new Set<number>();
  const usedComp = new Set<number>();
  const matches: MatchResult['matches'] = [];
  for (const c of cands) {
    if (usedTruth.has(c.ti) || usedComp.has(c.ci)) continue;
    usedTruth.add(c.ti); usedComp.add(c.ci);
    matches.push({
      truthId: defects[c.ti].id,
      componentId: components[c.ci].id,
      iouGate: 0,
      distPx: c.dist,
    });
  }
  return {
    matches,
    missedTruthIds: defects.filter((_, i) => !usedTruth.has(i)).map((d) => d.id),
    falsePositiveComponentIds: components.filter((c) => !usedComp.has(c.id - 1)).map((c) => c.id),
  };
}

export function computeMetrics(
  defects: DefectInstance[],
  components: DetectedComponent[],
  match: MatchResult,
  timing: { detectMs: number; captureMs?: number; residualSigma: number },
): FrameMetrics {
  const truthCount = defects.length;
  const matchedCount = match.matches.length;
  const missedCount = match.missedTruthIds.length;
  const fpCount = match.falsePositiveComponentIds.length;
  return {
    truthCount,
    detectedCount: components.length,
    matchedCount,
    missedCount,
    falsePositiveCount: fpCount,
    missRate: truthCount > 0 ? missedCount / truthCount : 0,
    fpCount,
    precision: matchedCount + fpCount > 0 ? matchedCount / (matchedCount + fpCount) : 1,
    recall: truthCount > 0 ? matchedCount / truthCount : 1,
    detectMs: timing.detectMs,
    captureMs: timing.captureMs ?? 0,
    residualSigma: timing.residualSigma,
  };
}

/** 生成 SEMU 行（结合检测命中） */
export function buildSemuRows(
  defects: DefectInstance[],
  match: MatchResult,
  grayCode: number,
  preset: ColorPreset,
  panel: PanelSpec,
  eyeThreshold = 1.0,
): SemuResult[] {
  const hit = new Set(match.matches.map((m) => m.truthId));
  return defects.map((d) => evaluateSemu(d, grayCode, preset, panel, hit.has(d.id), eyeThreshold));
}

/** 完整 CPU 单帧评估（成像+检测+匹配+SEMU），供验收/回退使用 */
export function evaluateFrameCPU(opts: {
  panel: PanelSpec;
  testSet: TestSet;
  cam: import('./types').CameraParams;
  prep: import('./types').PreprocessParams;
  params: DetectParams;
  colorPreset: ColorPreset;
  eyeThreshold?: number;
  ss?: number;
}): { frame: CpuFrame; det: DetectionOutput; match: MatchResult; metrics: FrameMetrics; semu: SemuResult[] } {
  const { panel, testSet, cam, prep, params, colorPreset } = opts;
  const frame = captureCPU({
    panel, defects: testSet.defects, cam, prep,
    grayCode: testSet.grayCode, preset: colorPreset, supersample: opts.ss ?? 4,
  });
  const det = detectCPU(frame.gray, frame.width, frame.height, params);
  const match = matchDetections(det.components, testSet.defects, frame.geometry, frame.width, frame.height);
  const metrics = computeMetrics(testSet.defects, det.components, match, {
    detectMs: det.detectMs, captureMs: frame.captureMs, residualSigma: det.sigma,
  });
  const semu = buildSemuRows(testSet.defects, match, testSet.grayCode, colorPreset, panel, opts.eyeThreshold);
  return { frame, det, match, metrics, semu };
}

/** 参数扫描：固定帧（或重成像），遍历参数网格，输出曲线点 */
export function sweepDetectParams(
  gray: Float32Array, w: number, h: number,
  defects: DefectInstance[], geom: CameraGeometry,
  grid: { bgSigma?: number[]; thresholdSigma?: number[] },
  base: DetectParams,
  seriesKey: 'thresholdSigma' | 'bgSigma',
): CurvePoint[] {
  const xs = seriesKey === 'thresholdSigma' ? (grid.thresholdSigma ?? []) : (grid.bgSigma ?? []);
  const series = seriesKey === 'thresholdSigma'
    ? (grid.bgSigma ?? [base.bgSigma]).map((b) => `bg=${b}`)
    : (grid.thresholdSigma ?? [base.thresholdSigma]).map((t) => `k=${t}`);
  const out: CurvePoint[] = [];
  for (const s of series) {
    const fixed = seriesKey === 'thresholdSigma'
      ? { bgSigma: parseFloat(s.replace('bg=', '')), thresholdSigma: base.thresholdSigma }
      : { bgSigma: base.bgSigma, thresholdSigma: parseFloat(s.replace('k=', '')) };
    for (const x of xs) {
      const params: DetectParams = { ...base, ...fixed, [seriesKey]: x };
      const det = detectCPU(gray, w, h, params);
      const match = matchDetections(det.components, defects, geom, w, h);
      const m = computeMetrics(defects, det.components, match, { detectMs: det.detectMs, residualSigma: det.sigma });
      out.push({
        x, series: s,
        missRate: m.missRate, fpCount: m.fpCount, recall: m.recall, precision: m.precision,
        detectMs: m.detectMs,
      });
    }
  }
  return out;
}

/** 灰阶扫描：每个灰阶重新成像（低灰阶 gamma 放大相对对比），用固定检测参数 */
export function sweepGrayLevels(opts: {
  panel: PanelSpec;
  defects: DefectInstance[];
  cam: import('./types').CameraParams;
  prep: import('./types').PreprocessParams;
  params: DetectParams;
  preset: ColorPreset;
  grays: number[];
  eyeThreshold?: number;
}): CurvePoint[] {
  const out: CurvePoint[] = [];
  for (const gray of opts.grays) {
    const ts: TestSet = {
      id: `gray-${gray}`, name: '', panelId: opts.panel.id, seed: 1,
      grayCode: gray, colorPresetId: opts.preset.id, defects: opts.defects, createdAt: 0,
    };
    const r = evaluateFrameCPU({
      panel: opts.panel, testSet: ts, cam: opts.cam, prep: opts.prep,
      params: opts.params, colorPreset: opts.preset, eyeThreshold: opts.eyeThreshold, ss: 1,
    });
    const semuAvg = r.semu.reduce((s, q) => s + q.semu, 0) / Math.max(1, r.semu.length);
    const visibleRatio = r.semu.filter((q) => q.humanVisible).length / Math.max(1, r.semu.length);
    out.push({
      x: gray, series: '漏检率', missRate: r.metrics.missRate,
      fpCount: r.metrics.fpCount, recall: r.metrics.recall, precision: r.metrics.precision,
      semuAvg,
      detectMs: r.metrics.detectMs,
    });
    // SEMU 均值 / 人眼可见比例作为独立曲线系列（图表按 series 分色、右轴绘制）
    out.push({
      x: gray, series: 'SEMU均值', missRate: 0, fpCount: 0,
      recall: visibleRatio, precision: semuAvg, semuAvg,
    });
  }
  return out;
}

export { cameraGeometry };
