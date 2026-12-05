/** 统计评估: 在试验集上跑后端管线, 汇总漏检/误检、阈值扫描曲线与 4K 耗时 */
import type {
  Trial, DetectParams, TrialMetrics, ThresholdPoint, EvalRunRecord,
} from './types';
import { detectFromMaps } from './detect';
import type { Backend } from './backend';
import { THRESHOLD_SWEEP, TARGET_MISS_RATE, TARGET_4K_DETECT_MS } from './defaults';

export interface EvalProgress {
  done: number;
  total: number;
  message: string;
}

export interface EvalResult {
  records: TrialMetrics[];
  sweep: ThresholdPoint[];
  summary: EvalRunRecord['summary'];
  /** 每个试验的 score 缓存(供页面复用) */
  scores: Map<string, Float32Array>;
  outputs: Map<string, { corrected: Float32Array; displayRGBA: Uint8ClampedArray; imagingMs: number }>;
}

function emptyByType(): TrialMetrics['byType'] {
  return {
    point: { n: 0, missed: 0 },
    line: { n: 0, missed: 0 },
    block: { n: 0, missed: 0 },
  };
}

export async function runEvaluation(
  trials: Trial[],
  backend: Backend,
  params: DetectParams,
  opts: {
    thresholds?: number[];
    seed?: number;
    onProgress?: (p: EvalProgress) => void;
    keepImages?: boolean;
  } = {},
): Promise<EvalResult> {
  const thresholds = opts.thresholds ?? THRESHOLD_SWEEP;
  const records: TrialMetrics[] = [];
  const sweepAgg = thresholds.map((t) => ({ threshold: t, tp: 0, fn: 0, fp: 0, nTruth: 0 }));
  const scores = new Map<string, Float32Array>();
  const outputs = new Map<string, { corrected: Float32Array; displayRGBA: Uint8ClampedArray; imagingMs: number }>();

  let totalTruth = 0;
  let totalMiss = 0;
  let totalFp = 0;
  let max4kMs = 0;

  for (let ti = 0; ti < trials.length; ti++) {
    const trial = trials[ti];
    opts.onProgress?.({ done: ti, total: trials.length, message: `成像仿真 ${trial.name}` });
    const out = await backend.capture(trial);
    const { diff, score, ms: scoreMs } = await backend.computeResidual(out.corrected, out.width, out.height, params.bgSigma);
    scores.set(trial.id, score);
    if (opts.keepImages) {
      outputs.set(trial.id, { corrected: out.corrected, displayRGBA: out.displayRGBA, imagingMs: out.imagingMs });
    }

    // 默认参数结果
    const res = detectFromMaps({ diff, score }, trial, { ...params }, { background: scoreMs }, backend.kind);
    const byType = emptyByType();
    const missedSet = new Set(res.missedTruthIds);
    for (const d of trial.defects) {
      byType[d.type].n++;
      if (missedSet.has(d.id)) byType[d.type].missed++;
    }
    const detMs = res.timingMs.total;
    const is4k = trial.imaging.camW >= 3840 && trial.imaging.camH >= 2160;
    if (is4k) max4kMs = Math.max(max4kMs, detMs);

    records.push({
      trialId: trial.id,
      name: trial.name,
      gray: trial.gray,
      is4k,
      nTruth: trial.defects.length,
      tp: res.tp, fn: res.fn, fp: res.fp,
      missRate: trial.defects.length ? res.fn / trial.defects.length : 0,
      fpPerImage: res.fp,
      byType,
      timingMs: detMs,
      backend: backend.kind,
    });
    totalTruth += trial.defects.length;
    totalMiss += res.fn;
    totalFp += res.fp;

    // 阈值扫描(复用残差; 固定阈值, 关闭自适应以呈现纯阈值权衡曲线)
    for (let si = 0; si < thresholds.length; si++) {
      const p2: DetectParams = { ...params, threshold: thresholds[si], adaptiveK: 0 };
      const r2 = detectFromMaps({ diff, score }, trial, p2);
      const agg = sweepAgg[si];
      agg.tp += r2.tp; agg.fn += r2.fn; agg.fp += r2.fp; agg.nTruth += trial.defects.length;
    }
    opts.onProgress?.({ done: ti + 1, total: trials.length, message: `完成 ${trial.name}` });
    // 让出主线程
    await new Promise((r) => setTimeout(r, 0));
  }

  const sweep: ThresholdPoint[] = sweepAgg.map((a) => ({
    threshold: a.threshold,
    missRate: a.nTruth ? a.fn / a.nTruth : 0,
    fpTotal: a.fp,
    tp: a.tp, fn: a.fn,
  }));

  const missRate = totalTruth ? totalMiss / totalTruth : 0;
  return {
    records, sweep, scores, outputs,
    summary: {
      totalTruth, totalMiss, missRate, totalFp,
      maxDetectMs4k: max4kMs,
      meetsMissTarget: missRate < TARGET_MISS_RATE,
      meetsTimeTarget: max4kMs === 0 ? true : max4kMs < TARGET_4K_DETECT_MS,
      backend: backend.kind,
    },
  };
}

/** 阈值 + 背景尺度的二维搜索(用于标定默认参数) */
export async function tuneParams(
  trials: Trial[],
  backend: Backend,
  base: DetectParams,
  bgSigmas: number[],
  thresholds: number[],
  onLog?: (line: string) => void,
): Promise<{ best: DetectParams; grid: { bgSigma: number; threshold: number; missRate: number; fp: number }[] }> {
  const grid: { bgSigma: number; threshold: number; missRate: number; fp: number }[] = [];
  // 每个 bgSigma 只算一次 score
  for (const bg of bgSigmas) {
    const cache = new Map<string, { diff: Float32Array; score: Float32Array }>();
    for (const trial of trials) {
      const out = await backend.capture(trial);
      const maps = await backend.computeResidual(out.corrected, out.width, out.height, bg);
      cache.set(trial.id, { diff: maps.diff, score: maps.score });
    }
    for (const th of thresholds) {
      let fn = 0, n = 0, fp = 0;
      for (const trial of trials) {
        const maps = cache.get(trial.id)!;
        const r = detectFromMaps(maps, trial, { ...base, bgSigma: bg, threshold: th, adaptiveK: 0 });
        fn += r.fn; n += trial.defects.length; fp += r.fp;
      }
      const missRate = n ? fn / n : 0;
      grid.push({ bgSigma: bg, threshold: th, missRate, fp });
      onLog?.(`bg=${bg.toString().padStart(3)} th=${th.toFixed(4)} miss=${(missRate * 100).toFixed(2)}% fp=${fp}`);
    }
  }
  // 选漏检达标且 FP 最少的配置; 否则选漏检最低
  const feasible = grid.filter((g) => g.missRate < TARGET_MISS_RATE);
  const pool = feasible.length ? feasible : grid;
  pool.sort((a, b) => a.fp - b.fp || a.missRate - b.missRate);
  const best0 = pool[0];
  return { best: { ...base, bgSigma: best0.bgSigma, threshold: best0.threshold, adaptiveK: 0 }, grid };
}
