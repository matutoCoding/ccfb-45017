// ============================================================
// WebGPU 引擎：把 shaders.ts 的 WGSL pass 编排成完整成像/检测链。
// 浏览器中使用 navigator.gpu；Node 验收脚本注入 webgpu(Dawn) 的 gpu 对象，
// 从而可以在本机对“真实着色器”做端到端验证与 4K 计时。
// ============================================================
import {
  PARAM_FIELDS, PARAM_COUNT, MAX_DEFECTS, DEFECT_FLOATS, SHADERS,
} from './shaders';
import type {
  CameraParams, ColorPreset, DetectParams, DefectInstance, PanelSpec, PreprocessParams,
} from '../core/types';
import { cameraGeometry, type CameraGeometry } from '../core/model';
import { analyzeDiff, type AnalyzeResult } from '../core/pipeline-cpu';
import type { GpuStatus } from '../core/types';

export interface CaptureImages {
  width: number;
  height: number;
  /** 色调映射后的 RGBA（原始相机图），长度 w*h*4 */
  rawRGBA: Uint8ClampedArray;
  /** 预处理（FFC+摩尔纹）后 RGBA */
  procRGBA: Uint8ClampedArray;
  captureMs: number;
  geometry: CameraGeometry;
  backend: 'webgpu' | 'dawn';
}

export interface GpuDetectResult extends AnalyzeResult {
  diff: Float32Array;
  detectMs: number;
}

const ENTRY: Record<keyof typeof SHADERS, string> = {
  render: 'renderMain',
  flat: 'flatMain',
  camera: 'cameraMain',
  ffc: 'ffcMain',
  blur: 'blurMain',
  diff: 'diffMain',
  tonemap: 'tonemapMain',
  smoothR32: 'smoothR32Main',
};

function align256(n: number): number {
  return Math.ceil(n / 256) * 256;
}

export async function probeWebGPU(gpuLike?: GPU): Promise<GpuStatus> {
  try {
    const g = gpuLike ?? (globalThis as { navigator?: { gpu?: GPU } }).navigator?.gpu;
    if (!g) return { available: false, reason: '当前浏览器未暴露 WebGPU（请使用 Chrome/Edge 113+ 或开启硬件加速）', backend: 'cpu' };
    const adapter = await g.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return { available: false, reason: '未请求到 WebGPU 适配器（显卡驱动/硬件加速问题）', backend: 'cpu' };
    const info = (adapter as unknown as { info?: Record<string, string> }).info;
    const name = info?.device || info?.description || info?.vendor || 'WebGPU Adapter';
    return { available: true, adapter: name, device: info?.description ?? '', backend: 'webgpu' };
  } catch (e) {
    return { available: false, reason: e instanceof Error ? e.message : String(e), backend: 'cpu' };
  }
}

export class GpuEngine {
  readonly device: GPUDevice;
  readonly backend: 'webgpu' | 'dawn';
  private pipelines = new Map<string, GPUComputePipeline>();
  private paramsBuf: GPUBuffer;
  private defectsBuf: GPUBuffer;
  private sampler: GPUSampler;

  private w = 0;
  private h = 0;
  private tex: {
    A: GPUTexture; B: GPUTexture; C: GPUTexture; D: GPUTexture;
    flat: GPUTexture; diff: GPUTexture; diffTmp: GPUTexture; diffOut: GPUTexture;
    disp: GPUTexture;
  } | null = null;
  private diffStaging: GPUBuffer | null = null;
  private rawDispStaging: GPUBuffer | null = null;
  private procDispStaging: GPUBuffer | null = null;
  private diffRowPitch = 0;
  private dispRowPitch = 0;

  /** 当前 proc 纹理是 C（摩尔纹开）还是 A（关闭） */
  private procIsC = true;
  private diffCache: { key: string; bgSigma: number; diff: Float32Array } | null = null;
  /** 单次编码中创建的 pass 参数缓冲，提交后统一销毁（不能在 submit 前 destroy） */
  private transient: GPUBuffer[] = [];

  private flushTransient(): void {
    for (const b of this.transient) { try { b.destroy(); } catch { /* 已销毁 */ } }
    this.transient = [];
  }

  private constructor(device: GPUDevice, backend: 'webgpu' | 'dawn') {
    this.device = device;
    this.backend = backend;
    this.paramsBuf = device.createBuffer({ size: 1024, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.defectsBuf = device.createBuffer({
      size: MAX_DEFECTS * DEFECT_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.sampler = device.createSampler({
      magFilter: 'linear', minFilter: 'linear',
      addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
    });
  }

  static async create(gpuLike?: unknown, backend: 'webgpu' | 'dawn' = 'webgpu'): Promise<GpuEngine> {
    const g = (gpuLike ?? (globalThis as { navigator?: { gpu?: GPU } }).navigator?.gpu) as GPU | undefined;
    if (!g) throw new Error('WebGPU 不可用');
    const adapter = await g.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('无 WebGPU 适配器');
    const device = await adapter.requestDevice();
    const engine = new GpuEngine(device, backend);
    await engine.initPipelines();
    return engine;
  }

  private async initPipelines(): Promise<void> {
    for (const key of Object.keys(SHADERS) as (keyof typeof SHADERS)[]) {
      const code = SHADERS[key];
      const module = this.device.createShaderModule({ code });
      const info = await module.getCompilationInfo();
      const errors = info.messages.filter((m) => m.type === 'error');
      if (errors.length) {
        throw new Error(`WGSL 编译失败 [${key}]:\n` + errors.map((m) => `  L${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
      }
      const pipeline = await this.device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module, entryPoint: ENTRY[key] },
      });
      this.pipelines.set(key, pipeline);
    }
  }

  private pipeline(key: keyof typeof SHADERS): GPUComputePipeline {
    const p = this.pipelines.get(key);
    if (!p) throw new Error(`管线未初始化: ${key}`);
    return p;
  }

  private writeParams(values: Record<string, number>): void {
    const arr = new Float32Array(PARAM_COUNT);
    for (let i = 0; i < PARAM_FIELDS.length; i++) arr[i] = values[PARAM_FIELDS[i]] ?? 0;
    this.device.queue.writeBuffer(this.paramsBuf, 0, arr);
  }

  private writeDefects(defects: DefectInstance[]): void {
    const arr = new Float32Array(MAX_DEFECTS * DEFECT_FLOATS);
    const kindCode = (k: DefectInstance['kind']): number => (k === 'point' ? 0 : k === 'line' ? 1 : 2);
    const n = Math.min(defects.length, MAX_DEFECTS);
    for (let i = 0; i < n; i++) {
      const d = defects[i];
      const o = i * DEFECT_FLOATS;
      arr[o + 0] = d.cxMm;
      arr[o + 1] = d.cyMm;
      arr[o + 2] = d.wMm;
      arr[o + 3] = d.hMm;
      arr[o + 4] = d.ampCode;
      arr[o + 5] = (d.angleDeg * Math.PI) / 180;
      arr[o + 6] = kindCode(d.kind);
      arr[o + 7] = d.shape === 'flat' ? 1 : 0;
      arr[o + 8] = d.areaMm2;
      arr[o + 9] = d.seed % 100000;
    }
    this.device.queue.writeBuffer(this.defectsBuf, 0, arr);
  }

  private ensureTextures(w: number, h: number): void {
    if (this.tex && this.w === w && this.h === h) return;
    this.destroyTextures();
    const device = this.device;
    const colorUsage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING;
    const mk = (format: GPUTextureFormat, usage: GPUTextureUsageFlags): GPUTexture =>
      device.createTexture({ size: { width: w, height: h }, format, usage });
    this.tex = {
      A: mk('rgba16float', colorUsage),
      B: mk('rgba16float', colorUsage),
      C: mk('rgba16float', colorUsage),
      D: mk('rgba16float', colorUsage),
      flat: mk('r32float', GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING),
      diff: mk('r32float', GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING),
      diffTmp: mk('r32float', GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING),
      diffOut: mk('r32float', GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC),
      disp: mk('rgba8unorm', GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC),
    };
    this.diffRowPitch = align256(w * 4);
    this.dispRowPitch = align256(w * 4);
    this.diffStaging = device.createBuffer({ size: this.diffRowPitch * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.rawDispStaging = device.createBuffer({ size: this.dispRowPitch * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.procDispStaging = device.createBuffer({ size: this.dispRowPitch * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.w = w; this.h = h;
    this.diffCache = null;
  }

  private destroyTextures(): void {
    if (!this.tex) return;
    for (const t of Object.values(this.tex)) t.destroy();
    this.tex = null;
    this.diffStaging?.destroy(); this.rawDispStaging?.destroy(); this.procDispStaging?.destroy();
    this.diffStaging = this.rawDispStaging = this.procDispStaging = null;
  }

  private bindGroup(pipeline: GPUComputePipeline, entries: GPUBindGroupEntry[]): GPUBindGroup {
    return this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
  }

  private dispatchPass(encoder: GPUCommandEncoder, pipeline: GPUComputePipeline, bg: GPUBindGroup, w: number, h: number): void {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    pass.end();
  }

  /** 一次可分离高斯（H 或 V），使用独立 BParams 缓冲 */
  private blurPass(encoder: GPUCommandEncoder, src: GPUTexture, dst: GPUTexture, sigma: number, dir: 0 | 1): void {
    const pipe = this.pipeline('blur');
    const bp = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(bp, 0, new Float32Array([this.w, this.h, sigma, dir]));
    const bg = this.bindGroup(pipe, [
      { binding: 0, resource: { buffer: bp } },
      { binding: 1, resource: src.createView() },
      { binding: 2, resource: this.sampler },
      { binding: 3, resource: dst.createView() },
    ]);
    this.dispatchPass(encoder, pipe, bg, this.w, this.h);
    this.transient.push(bp);
  }

  /** r32 差分图可分离高斯平滑（阈值前匹配滤波） */
  private smoothR32Pass(encoder: GPUCommandEncoder, src: GPUTexture, dst: GPUTexture, sigma: number, dir: 0 | 1): void {
    const pipe = this.pipeline('smoothR32');
    const sp = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(sp, 0, new Float32Array([this.w, this.h, sigma, dir]));
    const bg = this.bindGroup(pipe, [
      { binding: 0, resource: { buffer: sp } },
      { binding: 1, resource: src.createView() },
      { binding: 2, resource: dst.createView() },
    ]);
    this.dispatchPass(encoder, pipe, bg, this.w, this.h);
    this.transient.push(sp);
  }

  async capture(opts: {
    panel: PanelSpec; defects: DefectInstance[]; cam: CameraParams;
    prep: PreprocessParams; grayCode: number; preset: ColorPreset;
  }): Promise<CaptureImages> {
    const t0 = performance.now();
    const { panel, defects, cam, prep, grayCode, preset } = opts;
    const w = cam.resX, h = cam.resY;
    this.ensureTextures(w, h);
    const T = this.tex!;
    const geom = cameraGeometry(panel, cam);

    this.writeParams({
      width: w, height: h, mmPerPx: geom.mmPerPx,
      grayCode, gamma: panel.gamma, peakLum: panel.peakLum,
      arrangement: panel.arrangement === 'diamond' ? 1 : 0,
      subPitchXFrac: panel.subPitchXFrac, subPitchYFrac: panel.subPitchYFrac,
      fill: panel.fill, diamondPhase: panel.diamondPhase, nativeUneven: panel.nativeUneven,
      panelWMm: panel.widthMm, panelHMm: panel.heightMm, panelResX: panel.resX, panelResY: panel.resY,
      cg0: preset.gain[0], cg1: preset.gain[1], cg2: preset.gain[2],
      co0: preset.offsetCode[0], co1: preset.offsetCode[1], co2: preset.offsetCode[2],
      psfSigma: geom.psfSigmaPx, exposureGain: cam.exposureGain,
      noiseSigma: cam.noiseSigma, shotK: 1 / 200, prnuAmt: cam.prnuAmt, vignetteAmt: cam.vignetteAmt,
      darkLevel: 0.002, seed: cam.seed,
      ffcStrength: prep.ffcStrength, moireSigma: prep.moireSigma, moireEnabled: prep.moireEnabled ? 1 : 0,
      defectCount: Math.min(defects.length, MAX_DEFECTS), ss: 2,
    });
    this.writeDefects(defects);

    const encoder = this.device.createCommandEncoder();

    // 1) 场景渲染 → A
    {
      const pipe = this.pipeline('render');
      const bg = this.bindGroup(pipe, [
        { binding: 0, resource: { buffer: this.paramsBuf } },
        { binding: 1, resource: { buffer: this.defectsBuf } },
        { binding: 2, resource: T.A.createView() },
      ]);
      this.dispatchPass(encoder, pipe, bg, w, h);
    }
    // 2) 平场 → flat
    {
      const pipe = this.pipeline('flat');
      const bg = this.bindGroup(pipe, [
        { binding: 0, resource: { buffer: this.paramsBuf } },
        { binding: 1, resource: T.flat.createView() },
      ]);
      this.dispatchPass(encoder, pipe, bg, w, h);
    }
    // 3) 镜头 PSF：A → B(H) → C(V)
    this.blurPass(encoder, T.A, T.B, geom.psfSigmaPx, 0);
    this.blurPass(encoder, T.B, T.C, geom.psfSigmaPx, 1);
    // 4) 相机响应 → D
    {
      const pipe = this.pipeline('camera');
      const bg = this.bindGroup(pipe, [
        { binding: 0, resource: { buffer: this.paramsBuf } },
        { binding: 1, resource: T.C.createView() },
        { binding: 2, resource: T.flat.createView() },
        { binding: 3, resource: T.D.createView() },
      ]);
      this.dispatchPass(encoder, pipe, bg, w, h);
    }
    // 5) FFC → A（复用场景纹理）
    {
      const pipe = this.pipeline('ffc');
      const bg = this.bindGroup(pipe, [
        { binding: 0, resource: { buffer: this.paramsBuf } },
        { binding: 1, resource: T.D.createView() },
        { binding: 2, resource: T.flat.createView() },
        { binding: 3, resource: T.A.createView() },
      ]);
      this.dispatchPass(encoder, pipe, bg, w, h);
    }
    // 6) 摩尔纹去除（可分离低通）：A → B(H) → C(V)；关闭时 proc = A
    if (prep.moireEnabled && prep.moireSigma > 0.02) {
      this.blurPass(encoder, T.A, T.B, prep.moireSigma, 0);
      this.blurPass(encoder, T.B, T.C, prep.moireSigma, 1);
      this.procIsC = true;
    } else {
      this.procIsC = false;
    }
    const procTex = this.procIsC ? T.C : T.A;

    // 7) 色调映射 + 读回：raw(D) 与 proc
    const tonemap = this.pipeline('tonemap');
    {
      const bg = this.bindGroup(tonemap, [
        { binding: 0, resource: T.D.createView() },
        { binding: 1, resource: T.disp.createView() },
      ]);
      this.dispatchPass(encoder, tonemap, bg, w, h);
      encoder.copyTextureToBuffer(
        { texture: T.disp },
        { buffer: this.rawDispStaging!, offset: 0, bytesPerRow: this.dispRowPitch },
        { width: w, height: h },
      );
    }
    {
      const bg = this.bindGroup(tonemap, [
        { binding: 0, resource: procTex.createView() },
        { binding: 1, resource: T.disp.createView() },
      ]);
      this.dispatchPass(encoder, tonemap, bg, w, h);
      encoder.copyTextureToBuffer(
        { texture: T.disp },
        { buffer: this.procDispStaging!, offset: 0, bytesPerRow: this.dispRowPitch },
        { width: w, height: h },
      );
    }

    this.device.queue.submit([encoder.finish()]);
    this.flushTransient();

    const [rawRGBA, procRGBA] = await Promise.all([
      this.readRGBA(this.rawDispStaging!, this.dispRowPitch, w, h),
      this.readRGBA(this.procDispStaging!, this.dispRowPitch, w, h),
    ]);

    this.diffCache = null;
    return { width: w, height: h, rawRGBA, procRGBA, captureMs: performance.now() - t0, geometry: geom, backend: this.backend };
  }

  private async readRGBA(staging: GPUBuffer, rowPitch: number, w: number, h: number): Promise<Uint8ClampedArray> {
    await staging.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(staging.getMappedRange());
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      out.set(mapped.subarray(y * rowPitch, y * rowPitch + w * 4), y * w * 4);
    }
    staging.unmap();
    return out;
  }

  /** 检测：WGSL 背景模糊 + 差分 + 差分平滑，读回 diff 后做阈值/连通域/过滤。
   *  背景尺度或平滑 sigma 变化时重算 GPU 链；仅阈值/尺寸参数变化时复用 diff。 */
  async detect(params: DetectParams): Promise<GpuDetectResult> {
    const t0 = performance.now();
    const T = this.tex;
    if (!T) throw new Error('尚未成像，无检测输入');
    const w = this.w, h = this.h;
    const smoothSigma = params.diffSmoothSigma ?? 0;
    const cacheKey = `${params.bgSigma}:${smoothSigma}`;

    if (!this.diffCache || this.diffCache.key !== cacheKey) {
      const encoder = this.device.createCommandEncoder();
      const procTex = this.procIsC ? T.C : T.A;
      // 背景模糊输出到空闲纹理：proc=C 时 bg→A；proc=A 时 bg→C
      const bgTex = this.procIsC ? T.A : T.C;
      this.blurPass(encoder, procTex, T.B, params.bgSigma, 0);
      this.blurPass(encoder, T.B, bgTex, params.bgSigma, 1);
      // 差分 → T.diff(r32)
      {
        const pipe = this.pipeline('diff');
        const bg = this.bindGroup(pipe, [
          { binding: 0, resource: procTex.createView() },
          { binding: 1, resource: bgTex.createView() },
          { binding: 2, resource: T.diff.createView() },
        ]);
        this.dispatchPass(encoder, pipe, bg, w, h);
      }
      // 阈值前差分平滑（匹配滤波）：diff → diffTmp(H) → diffOut(V)
      let readSrc = T.diff;
      if (smoothSigma > 0.02) {
        this.smoothR32Pass(encoder, T.diff, T.diffTmp, smoothSigma, 0);
        this.smoothR32Pass(encoder, T.diffTmp, T.diffOut, smoothSigma, 1);
        readSrc = T.diffOut;
      }
      encoder.copyTextureToBuffer(
        { texture: readSrc },
        { buffer: this.diffStaging!, offset: 0, bytesPerRow: this.diffRowPitch },
        { width: w, height: h },
      );
      this.device.queue.submit([encoder.finish()]);
      this.flushTransient();

      await this.diffStaging!.mapAsync(GPUMapMode.READ);
      const mapped = new Float32Array(this.diffStaging!.getMappedRange());
      const diff = new Float32Array(w * h);
      const pitchF = this.diffRowPitch / 4;
      for (let y = 0; y < h; y++) diff.set(mapped.subarray(y * pitchF, y * pitchF + w), y * w);
      this.diffStaging!.unmap();
      this.diffCache = { key: cacheKey, bgSigma: params.bgSigma, diff };
    }

    const analyzed = analyzeDiff(this.diffCache.diff, w, h, params);
    return { ...analyzed, diff: this.diffCache.diff, detectMs: performance.now() - t0 };
  }

  dispose(): void {
    this.destroyTextures();
    this.paramsBuf.destroy();
    this.defectsBuf.destroy();
    this.device.destroy();
  }

  /** 清除差分缓存（验收脚本重复计时 GPU 检测时使用） */
  clearDiffCache(): void {
    this.diffCache = null;
  }

  get backendName(): 'webgpu' | 'dawn' {
    return this.backend;
  }
}
