/** 浏览器内冒烟验收: 用当前后端(WebGPU 优先)跑代表性试验, 返回指标 JSON */
import { state } from './state';
import { defaultPanels } from './core/defaults';
import { generateBenchmarkTrials } from './core/generator';
import { detectFromMaps } from './core/detect';

export interface SmokeReport {
  backend: string;
  gpuAvailable: boolean | null;
  deviceLabel: string;
  trials: {
    name: string; w: number; h: number; is4k: boolean;
    imagingMs: number; residualMs: number; detectMs: number; totalDetectMs: number;
    nTruth: number; tp: number; fn: number; fp: number; missed: string[];
  }[];
  pooled: { truth: number; miss: number; missRate: number; fp: number };
  max4kDetectMs: number;
  passMiss: boolean;
  passTime: boolean;
  userAgent: string;
  webgpu: boolean;
}

export async function runSmoke(): Promise<SmokeReport> {
  const panels = defaultPanels();
  const all = generateBenchmarkTrials(panels, 45017);
  const picks = [
    all.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 64)!,
    all.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 255)!,
    all.find((t) => t.panel.id === 'panel-fhd-diamond' && t.gray === 64)!,
    all.find((t) => t.panel.id === 'panel-2k-stripe' && t.gray === 128)!,
  ];
  const detParams = { ...state.detect };
  const trialsOut: SmokeReport['trials'] = [];
  let truth = 0, miss = 0, fp = 0, max4k = 0;

  for (const trial of picks) {
    const out = await state.backend.capture(trial);
    const r = await state.backend.computeResidual(out.corrected, out.width, out.height, detParams.bgSigma);
    const det = detectFromMaps({ diff: r.diff, score: r.score }, trial, detParams, { background: r.ms }, state.backend.kind);
    const totalDetect = r.ms + det.timingMs.cc + det.timingMs.threshold;
    const is4k = trial.imaging.camW >= 3840 && trial.imaging.camH >= 2160;
    if (is4k) max4k = Math.max(max4k, totalDetect);
    truth += trial.defects.length; miss += det.fn; fp += det.fp;
    trialsOut.push({
      name: trial.name, w: out.width, h: out.height, is4k,
      imagingMs: Math.round(out.imagingMs), residualMs: Math.round(r.ms),
      detectMs: Math.round(det.timingMs.total), totalDetectMs: Math.round(totalDetect),
      nTruth: trial.defects.length, tp: det.tp, fn: det.fn, fp: det.fp,
      missed: det.missedTruthIds,
    });
  }

  const missRate = truth ? miss / truth : 1;
  return {
    backend: state.backend.kind,
    gpuAvailable: state.session.gpuAvailable,
    deviceLabel: state.session.backendLabel,
    trials: trialsOut,
    pooled: { truth, miss, missRate, fp },
    max4kDetectMs: Math.round(max4k),
    passMiss: missRate < 0.02,
    passTime: max4k === 0 || max4k < 1000,
    userAgent: navigator.userAgent,
    webgpu: typeof navigator !== 'undefined' && !!navigator.gpu,
  };
}
