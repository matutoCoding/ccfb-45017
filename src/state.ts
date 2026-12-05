/** 全局应用状态: IDB 数据 + 当前选择 + 后端 + 成像/检测会话 */
import type {
  PanelConfig, DefectTemplate, DefectSet, EvalRunRecord, Trial,
  ImagingParams, DetectParams, SemuParams, DetectionResult,
} from './core/types';
import { ensureSeed, idb, listRuns } from './db';
import { defaultImaging, defaultDetect, defaultSemu, defaultPanels } from './core/defaults';
import { CpuBackend } from './core/pipeline-cpu';
import type { Backend, ImagingOutput } from './core/backend';
import { detectFromMaps, type ResidualMaps } from './core/detect';
import { createGpuBackend } from './gpu/backend-gpu';

export interface Session {
  trial: Trial | null;
  imaging: ImagingOutput | null;
  maps: ResidualMaps | null;
  detection: DetectionResult | null;
  busy: boolean;
  busyLabel: string;
  backendKind: 'webgpu' | 'cpu';
  backendLabel: string;
  gpuAvailable: boolean | null;
}

type Listener = () => void;

class AppState {
  panels: PanelConfig[] = [];
  templates: DefectTemplate[] = [];
  sets: DefectSet[] = [];
  runs: EvalRunRecord[] = [];

  panelId = 'panel-4k-stripe';
  setId = '';
  gray = 128;
  imaging: ImagingParams = defaultImaging();
  detect: DetectParams = defaultDetect();
  semu: SemuParams = defaultSemu();

  backend: Backend = new CpuBackend();
  session: Session = {
    trial: null, imaging: null, maps: null, detection: null,
    busy: false, busyLabel: '', backendKind: 'cpu', backendLabel: 'CPU 参考管线', gpuAvailable: null,
  };

  private listeners = new Set<Listener>();
  subscribe(fn: Listener): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(): void { this.listeners.forEach((fn) => fn()); }

  async init(): Promise<void> {
    const seed = await ensureSeed();
    this.panels = seed.panels;
    this.templates = seed.templates;
    this.sets = seed.sets;
    this.setId = this.sets[0]?.id ?? '';
    this.runs = await listRuns();

    // 恢复持久化设置
    const saved = await idb.getKv<{
      panelId?: string; setId?: string; gray?: number;
      imaging?: ImagingParams; detect?: DetectParams; semu?: SemuParams;
      preferGpu?: boolean;
    }>('settings', {});
    if (saved.panelId && this.panels.some((p) => p.id === saved.panelId)) this.panelId = saved.panelId;
    if (saved.setId && this.sets.some((s) => s.id === saved.setId)) this.setId = saved.setId;
    if (typeof saved.gray === 'number') this.gray = saved.gray;
    if (saved.imaging) this.imaging = { ...defaultImaging(), ...saved.imaging };
    if (saved.detect) this.detect = { ...defaultDetect(), ...saved.detect };
    if (saved.semu) this.semu = { ...defaultSemu(), ...saved.semu };

    // 选择后端: 优先 WebGPU
    this.session.gpuAvailable = typeof navigator !== 'undefined' && !!navigator.gpu;
    try {
      const gpu = await createGpuBackend();
      if (gpu) {
        this.backend = gpu;
        this.session.backendKind = 'webgpu';
        this.session.backendLabel = `WebGPU/WGSL · ${gpu.deviceLabel}`;
      }
    } catch (e) {
      console.warn('WebGPU 初始化失败, 使用 CPU 后端', e);
    }
    this.emit();
  }

  persistSettings(): void {
    void idb.setKv('settings', {
      panelId: this.panelId, setId: this.setId, gray: this.gray,
      imaging: this.imaging, detect: this.detect, semu: this.semu,
    });
  }

  currentPanel(): PanelConfig {
    return this.panels.find((p) => p.id === this.panelId) ?? this.panels[0] ?? defaultPanels()[0];
  }
  currentSet(): DefectSet | undefined {
    return this.sets.find((s) => s.id === this.setId) ?? this.sets[0];
  }

  /** 由当前面板/缺陷集/灰阶/成像参数构造试验 */
  buildTrial(gray?: number, imagingOverride?: ImagingParams): Trial {
    const panel = this.currentPanel();
    const set = this.currentSet();
    const defects = set ? set.defects : [];
    const imaging = imagingOverride ?? this.imaging;
    // 相机分辨率跟随面板(默认): 若用户未自定义则在成像参数里已是 4K/对应值
    return {
      id: `trial-${panel.id}-g${gray ?? this.gray}-${Date.now().toString(36)}`,
      name: `${panel.name} · 灰阶 ${gray ?? this.gray}`,
      panel, defects, gray: gray ?? this.gray, imaging,
    };
  }

  setBusy(busy: boolean, label = ''): void {
    this.session.busy = busy;
    this.session.busyLabel = label;
    this.emit();
  }

  /** 拍摄: 成像仿真 */
  async captureCurrent(gray?: number): Promise<ImagingOutput> {
    const trial = this.buildTrial(gray);
    this.session.trial = trial;
    this.session.detection = null;
    this.session.maps = null;
    this.setBusy(true, 'WGSL 成像仿真中…');
    try {
      const out = await this.backend.capture(trial);
      this.session.imaging = out;
      this.setBusy(false);
      this.emit();
      return out;
    } catch (e) {
      this.setBusy(false);
      throw e;
    }
  }

  /** 检测: 背景估计+差分(后端) + 阈值/连通域/匹配(共享) */
  async detectCurrent(params?: DetectParams): Promise<DetectionResult> {
    if (!this.session.imaging || !this.session.trial) throw new Error('请先拍摄成像');
    const p = params ?? this.detect;
    this.setBusy(true, this.backend.kind === 'webgpu' ? 'WGSL 背景估计与差分…' : 'CPU 背景估计与差分…');
    try {
      const r = await this.backend.computeResidual(
        this.session.imaging.corrected,
        this.session.imaging.width, this.session.imaging.height,
        p.bgSigma,
      );
      const maps: ResidualMaps = { diff: r.diff, score: r.score, bgCoarse: new Float32Array(0), bgFine: new Float32Array(0) };
      this.session.maps = maps;
      const res = detectFromMaps(maps, this.session.trial, p, { background: r.ms }, this.backend.kind);
      this.session.detection = res;
      this.setBusy(false);
      this.emit();
      return res;
    } catch (e) {
      this.setBusy(false);
      throw e;
    }
  }

  async refreshRuns(): Promise<void> {
    this.runs = await listRuns();
    this.emit();
  }
}

export const state = new AppState();
