// 应用上下文：全局状态、跨页面编排动作、IndexedDB 数据装载
import { Runtime, type CaptureBundle, type DetectBundle, type CaptureArgs } from './runtime';
import {
  COLOR_PRESETS, DEFAULT_DETECT_PARAMS, DEFAULT_PREPROCESS_PARAMS,
  type CameraParams, type ColorPreset, type DetectParams, type FrameMetrics,
  type GpuStatus, type MatchResult, type PanelSpec, type PreprocessParams,
  type RunRecord, type SemuResult, type TestSet, type DefectTemplate,
} from '../core/types';
import { DEFAULT_PANEL, DIAMOND_PANEL, makeCameraParams } from '../core/model';
import { builtinTemplates, generateTestSet } from '../core/generate';
import { matchDetections, computeMetrics, buildSemuRows } from '../core/evaluate';
import { initialCameraAndDetect } from '../core/params';
import * as db from '../data/db';
import { toast as uiToast } from '../ui/dom';

export type PageId = 'panel' | 'library' | 'imaging' | 'detect' | 'eye' | 'stats';

export interface LastEvaluation {
  cap: CaptureBundle;
  det: DetectBundle;
  testSet: TestSet;
  match: MatchResult;
  metrics: FrameMetrics;
  semu: SemuResult[];
  gray: number;
  preset: ColorPreset;
}

export interface AppState {
  gpu: GpuStatus;
  panels: PanelSpec[];
  templates: DefectTemplate[];
  runs: RunRecord[];
  panelId: string;
  cam: CameraParams;
  prep: PreprocessParams;
  det: DetectParams;
  gray: number;
  colorPresetId: string;
  seed: number;
  testSet: TestSet | null;
  last: LastEvaluation | null;
  eyeThreshold: number;
  busy: boolean;
  /** 统计/人眼页的批量成像占用了引擎单槽纹理；回到检测页调参前需重拍主帧 */
  engineFrameStale: boolean;
}

export interface AppContext {
  runtime: Runtime;
  state: AppState;
  navigate: (p: PageId) => void;
  toast: (msg: string, kind?: 'info' | 'ok' | 'err' | 'warn', ms?: number) => void;
  reloadPanels: () => Promise<void>;
  reloadTemplates: () => Promise<void>;
  reloadRuns: () => Promise<void>;
  currentPanel: () => PanelSpec;
  currentPreset: () => ColorPreset;
  ensureDefaultTestSet: (force?: boolean) => TestSet;
  regenerateTestSet: (seed?: number) => TestSet;
  runEvaluation: (opts?: { onProgress?: (msg: string) => void }) => Promise<LastEvaluation>;
  /** 批量巡检用采集（会替换引擎当前帧，标记主帧失效） */
  batchCapture: (args: CaptureArgs) => Promise<CaptureBundle>;
  /** 不重新成像，仅用当前检测参数对最近一帧重跑检测/匹配/SEMU（滑块调参即时反馈） */
  rerunDetection: () => Promise<LastEvaluation | null>;
  saveRunRecord: (rec: Omit<RunRecord, 'id' | 'createdAt'>) => Promise<RunRecord>;
  setBusy: (b: boolean) => void;
}

export function newId(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function createAppContext(navigate: (p: PageId) => void): Promise<AppContext> {
  const runtime = await Runtime.create();
  await db.seedIfNeeded().catch(() => false);

  const initial = initialCameraAndDetect(runtime.backend);
  const state: AppState = {
    gpu: runtime.status,
    panels: [],
    templates: [],
    runs: [],
    panelId: DEFAULT_PANEL().id,
    cam: makeCameraParams(initial.camPreset, 45017),
    prep: { ...DEFAULT_PREPROCESS_PARAMS },
    det: { ...initial.det },
    gray: 128,
    colorPresetId: 'neutral',
    seed: 20260107,
    testSet: null,
    last: null,
    eyeThreshold: 1.0,
    busy: false,
    engineFrameStale: false,
  };

  const ctx: AppContext = {
    runtime, state, navigate,
    toast: (msg, kind = 'info', ms) => uiToast(msg, kind, ms),
    setBusy: (b) => { state.busy = b; },
    async reloadPanels() {
      state.panels = await db.listPanels();
      if (!state.panels.some((p) => p.id === state.panelId) && state.panels.length) {
        state.panelId = state.panels[0].id;
      }
    },
    async reloadTemplates() { state.templates = await db.listTemplates(); },
    async reloadRuns() { state.runs = await db.listRuns(); },
    currentPanel() {
      return state.panels.find((p) => p.id === state.panelId) ?? state.panels[0] ?? DEFAULT_PANEL();
    },
    currentPreset() {
      return COLOR_PRESETS.find((c) => c.id === state.colorPresetId) ?? COLOR_PRESETS[0];
    },
    ensureDefaultTestSet(force = false) {
      if (state.testSet && !force) return state.testSet;
      const panel = ctx.currentPanel();
      // 用缺陷库中全部模板生成；若库为空则用内置模板
      const tpls = state.templates.length ? state.templates : builtinTemplates();
      const set = generateTestSet(panel, tpls, {
        seed: state.seed, grayCode: state.gray, colorPresetId: state.colorPresetId,
        difficulty: 0.3,
      });
      state.testSet = set;
      return set;
    },
    regenerateTestSet(seed?: number) {
      state.seed = seed ?? Math.floor(Math.random() * 1e9);
      state.testSet = null;
      return ctx.ensureDefaultTestSet(true);
    },
    async runEvaluation(opts) {
      if (state.busy) throw new Error('正在运行中');
      state.busy = true;
      try {
        const panel = ctx.currentPanel();
        const preset = ctx.currentPreset();
        const testSet = ctx.ensureDefaultTestSet();
        testSet.grayCode = state.gray;
        testSet.colorPresetId = preset.id;
        opts?.onProgress?.('WGSL 成像仿真中…');
        const cap = await runtime.capture({
          panel, defects: testSet.defects, cam: state.cam, prep: state.prep,
          grayCode: state.gray, preset,
        });
        opts?.onProgress?.('背景估计 / 差分 / 阈值检测中…');
        const det = await runtime.detect(state.det, cap);
        const match = matchDetections(det.components, testSet.defects, cap.geometry, cap.width, cap.height);
        const metrics = computeMetrics(testSet.defects, det.components, match, {
          detectMs: det.detectMs, captureMs: cap.captureMs, residualSigma: det.sigma,
        });
        const semu = buildSemuRows(testSet.defects, match, state.gray, preset, panel, state.eyeThreshold);
        const last: LastEvaluation = {
          cap, det, testSet, match, metrics, semu,
          gray: state.gray, preset,
        };
        state.last = last;
        state.engineFrameStale = false;
        return last;
      } finally {
        state.busy = false;
      }
    },
    async batchCapture(args) {
      const cap = await runtime.capture(args);
      state.engineFrameStale = true;
      return cap;
    },
    async saveRunRecord(rec) {
      const full: RunRecord = { ...rec, id: newId('run'), createdAt: Date.now() };
      await db.saveRun(full);
      await ctx.reloadRuns();
      return full;
    },
    async rerunDetection() {
      // 若引擎单槽帧已被统计/人眼页的批量采集替换，先重拍主帧保证 GPU 纹理与 last 一致
      if (state.engineFrameStale) return ctx.runEvaluation();
      const prev = state.last;
      if (!prev) return null;
      state.busy = true;
      try {
        const det = await runtime.detect(state.det, prev.cap);
        const match = matchDetections(det.components, prev.testSet.defects, prev.cap.geometry, prev.cap.width, prev.cap.height);
        const metrics = computeMetrics(prev.testSet.defects, det.components, match, {
          detectMs: det.detectMs, captureMs: prev.cap.captureMs, residualSigma: det.sigma,
        });
        const semu = buildSemuRows(prev.testSet.defects, match, prev.gray, prev.preset, ctx.currentPanel(), state.eyeThreshold);
        const last: LastEvaluation = { ...prev, det, match, metrics, semu };
        state.last = last;
        return last;
      } finally {
        state.busy = false;
      }
    },
  };

  await ctx.reloadPanels();
  await ctx.reloadTemplates();
  await ctx.reloadRuns();
  // 默认选中内置 27" 面板（若 IDB 种子的 id 一致）
  if (state.panels.some((p) => p.id === DEFAULT_PANEL().id)) state.panelId = DEFAULT_PANEL().id;
  ctx.ensureDefaultTestSet();
  return ctx;
}

export { DEFAULT_PANEL, DIAMOND_PANEL, makeCameraParams };
