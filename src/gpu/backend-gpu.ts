/** WebGPU/WGSL 后端: 成像与背景差分全部在 GPU compute shader 中完成 */
import type { Trial } from '../core/types';
import type { Backend, ImagingOutput } from '../core/backend';
import { computeMapping, type Mapping } from '../core/model';
import { buildFlat, gaussianKernel } from '../core/pipeline-cpu';
import { WGSL_SOURCE } from './shaders';

const PARAM_FLOATS = 32;

function paramsBuffer(data: Float32Array): GPUBufferDescriptor & { size: number } {
  return { size: PARAM_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST };
}

export class GpuBackend implements Backend {
  readonly kind = 'webgpu' as const;
  readonly label = 'WebGPU / WGSL Compute';
  device: GPUDevice;
  deviceLabel: string;
  private module: GPUShaderModule;
  private pipes = new Map<string, GPUComputePipeline>();

  private constructor(device: GPUDevice, module: GPUShaderModule, deviceLabel: string) {
    this.device = device;
    this.module = module;
    this.deviceLabel = deviceLabel;
  }

  static async create(): Promise<GpuBackend | null> {
    if (typeof navigator === 'undefined' || !navigator.gpu) return null;
    let adapter: GPUAdapter | null = null;
    try {
      adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    } catch {
      adapter = null;
    }
    if (!adapter) return null;
    let device: GPUDevice;
    try {
      device = await adapter.requestDevice();
    } catch {
      return null;
    }
    let label = 'WebGPU Device';
    try {
      const info = (adapter as unknown as { info?: { description?: string; device?: string } }).info;
      label = info?.description || info?.device || (adapter as unknown as { name?: string }).name || 'WebGPU';
    } catch { /* ignore */ }
    const module = device.createShaderModule({ code: WGSL_SOURCE });
    // 提前编译以暴露着色器错误
    const info = await module.getCompilationInfo();
    const errs = info.messages.filter((m) => m.type === 'error');
    if (errs.length) {
      console.error('WGSL 编译错误:', errs.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('\n'));
      return null;
    }
    return new GpuBackend(device, module, label);
  }

  private pipe(entry: string): GPUComputePipeline {
    let p = this.pipes.get(entry);
    if (!p) {
      p = this.device.createComputePipeline({ layout: 'auto', compute: { module: this.module, entryPoint: entry } });
      this.pipes.set(entry, p);
    }
    return p;
  }

  private storageF32(n: number, data?: Float32Array): GPUBuffer {
    const buf = this.device.createBuffer({
      size: Math.max(4, n * 4),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    if (data) this.device.queue.writeBuffer(buf, 0, new Float32Array(data));
    return buf;
  }

  private paramsBuf(p: Record<string, number>): GPUBuffer {
    const a = new Float32Array(PARAM_FLOATS);
    const order = ['W','H','kx','ky','ox','oy','v0','gray','grayAbs','moireAmp','noiseSigma','shotK','seed',
      'exposure','colorLuma','demoireStrength','bgSigma','defectCount','flatEnabled','dFactor','coarseW','coarseH',
      'sigmaSmall','kernelR','bw','bh','kMix','psfSigma','moireLayout','pad0'];
    order.forEach((k, i) => { a[i] = p[k] ?? 0; });
    const buf = this.device.createBuffer(paramsBuffer(a));
    this.device.queue.writeBuffer(buf, 0, a);
    return buf;
  }

  private dispatch(entry: string, bindings: { b: number; buf: GPUBuffer }[], count: number): void {
    const pipeline = this.pipe(entry);
    const bg = this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: bindings.map((e) => ({ binding: e.b, resource: { buffer: e.buf } })),
    });
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(count / 256));
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  private async readF32(buf: GPUBuffer, count: number): Promise<Float32Array> {
    const size = count * 4;
    const staging = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(buf, 0, staging, 0, size);
    this.device.queue.submit([enc.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(count);
    out.set(new Float32Array(staging.getMappedRange()));
    staging.unmap();
    staging.destroy();
    return out;
  }

  async capture(trial: Trial): Promise<ImagingOutput> {
    const tStart = performance.now();
    const { panel, defects, gray, imaging: img } = trial;
    const W = img.camW, H = img.camH, N = W * H;
    const m: Mapping = computeMapping(panel, img);
    const flat = buildFlat(W, H, m, img.seed);

    const grayAbs = Math.min(2.2, Math.max(0.8, Math.pow(128 / Math.max(gray, 1), 0.35)));
    const colorLuma = 0.2126 * img.colorR + 0.7152 * img.colorG + 0.0722 * img.colorB;

    // 缺陷数据( stride 10 )
    const dData = new Float32Array(defects.length * 10);
    defects.forEach((d, i) => {
      const ang = (d.angleDeg * Math.PI) / 180;
      const o = i * 10;
      dData[o] = d.cx; dData[o + 1] = d.cy; dData[o + 2] = d.sizeX; dData[o + 3] = d.sizeY;
      dData[o + 4] = Math.cos(ang); dData[o + 5] = Math.sin(ang);
      dData[o + 6] = d.softness; dData[o + 7] = d.contrast;
      dData[o + 8] = d.polarity === 'bright' ? 1 : -1;
      dData[o + 9] = d.type === 'point' ? 0 : d.type === 'line' ? 1 : 2;
    });

    const fullParams: Record<string, number> = {
      W, H, kx: m.kx, ky: m.ky, ox: m.ox, oy: m.oy,
      v0: gray / 255, gray, grayAbs, moireAmp: 0.05,
      noiseSigma: img.noiseSigma, shotK: img.shotNoiseK, seed: img.seed >>> 0,
      exposure: img.exposureGain, colorLuma,
      demoireStrength: img.demoireStrength, bgSigma: 160,
      defectCount: defects.length, flatEnabled: img.flatCorrection ? 1 : 0,
      dFactor: 8, coarseW: Math.ceil(W / 8), coarseH: Math.ceil(H / 8),
      kernelR: 1, bw: W, bh: H, kMix: 0,
      psfSigma: m.psfSigma, moireLayout: panel.layout === 'diamond' ? 1 : 0,
    };
    const pFull = this.paramsBuf(fullParams);
    const defectBuf = this.storageF32(defects.length * 10, dData);
    const flatBuf = this.storageF32(N, flat);
    const rawBuf = this.storageF32(N);

    // 1) 渲染
    this.dispatch('render', [
      { b: 0, buf: pFull }, { b: 1, buf: defectBuf }, { b: 2, buf: flatBuf }, { b: 3, buf: rawBuf },
    ], N);

    // 2) 平场校正
    const corrOutBuf = this.storageF32(N);
    this.dispatch('flatCorrect', [
      { b: 0, buf: pFull }, { b: 2, buf: flatBuf }, { b: 4, buf: rawBuf }, { b: 5, buf: corrOutBuf },
    ], N);

    let correctedBuf: GPUBuffer = corrOutBuf;
    const buffersToDestroy: GPUBuffer[] = [pFull, defectBuf, flatBuf, rawBuf, corrOutBuf];

    // 3) 摩尔纹去除(可分离高斯 + 混合)
    if (img.demoireStrength > 0.01) {
      const sigma = 0.4 + img.demoireStrength * 1.05;
      const { k, R } = gaussianKernel(sigma, 5);
      const kernBuf = this.storageF32(k.length, k);
      const pDm = this.paramsBuf({
        ...fullParams,
        kernelR: R, bw: W, bh: H, kMix: Math.min(1, img.demoireStrength) * 0.82,
      });
      const tmpBuf = this.storageF32(N);
      const lowBuf = this.storageF32(N);
      const finalBuf = this.storageF32(N);
      this.dispatch('blurH', [
        { b: 0, buf: pDm }, { b: 6, buf: corrOutBuf }, { b: 7, buf: tmpBuf }, { b: 8, buf: kernBuf },
      ], N);
      this.dispatch('blurV', [
        { b: 0, buf: pDm }, { b: 6, buf: tmpBuf }, { b: 7, buf: lowBuf }, { b: 8, buf: kernBuf },
      ], N);
      this.dispatch('demMix', [
        { b: 0, buf: pDm }, { b: 4, buf: corrOutBuf }, { b: 9, buf: lowBuf }, { b: 10, buf: finalBuf },
      ], N);
      correctedBuf = finalBuf;
      buffersToDestroy.push(kernBuf, pDm, tmpBuf, lowBuf, finalBuf);
    }

    // 4) 回读: 原始相机图(显示) + 校正后信号(检测)
    const rawF = await this.readF32(rawBuf, N);
    const corrected = await this.readF32(correctedBuf, N);
    const displayRGBA = new Uint8ClampedArray(N * 4);
    for (let i = 0; i < N; i++) {
      const g = Math.max(0, Math.min(255, rawF[i] * 255)) | 0;
      const o = i * 4;
      displayRGBA[o] = g; displayRGBA[o + 1] = g; displayRGBA[o + 2] = g; displayRGBA[o + 3] = 255;
    }
    for (const b of buffersToDestroy) b.destroy();

    return {
      width: W, height: H, displayRGBA, corrected, flat, mapping: m,
      imagingMs: performance.now() - tStart, backend: 'webgpu',
    };
  }

  async computeResidual(corrected: Float32Array, W: number, H: number, bgSigma: number): Promise<{ diff: Float32Array; score: Float32Array; ms: number }> {
    const tStart = performance.now();
    const N = W * H;
    const d = bgSigma > 24 ? 8 : bgSigma > 8 ? 4 : 2;
    const cw = Math.ceil(W / d), ch = Math.ceil(H / d);
    const sigmaSmall = Math.max(0.6, bgSigma / d);
    const { k, R } = gaussianKernel(sigmaSmall, 24);

    const pMain = this.paramsBuf({
      W, H, kx: 1, ky: 1, ox: 0, oy: 0, v0: 0, gray: 128, grayAbs: 1, moireAmp: 0,
      noiseSigma: 0, shotK: 0, seed: 1, exposure: 1, colorLuma: 1,
      demoireStrength: 0, bgSigma, defectCount: 0, flatEnabled: 0,
      dFactor: d, coarseW: cw, coarseH: ch, sigmaSmall, kernelR: R,
      bw: W, bh: H, kMix: 0, psfSigma: 0.8, moireLayout: 0,
    });
    const corrBuf = this.storageF32(N, corrected);
    const coarseBuf = this.storageF32(cw * ch);
    const coarseTmp = this.storageF32(cw * ch);
    const coarseOut = this.storageF32(cw * ch);
    const kernBuf = this.storageF32(k.length, k);
    const bgBuf = this.storageF32(N);
    const diffBuf = this.storageF32(N);
    const scoreBuf = this.storageF32(N);

    // 下采样
    this.dispatch('downsample', [
      { b: 0, buf: pMain }, { b: 11, buf: corrBuf }, { b: 12, buf: coarseBuf },
    ], cw * ch);

    // 粗网格高斯 H/V(使用粗维度参数)
    const pCoarse = this.paramsBuf({
      W, H, dFactor: d, coarseW: cw, coarseH: ch, sigmaSmall, kernelR: R,
      bw: cw, bh: ch,
    });
    this.dispatch('blurH', [
      { b: 0, buf: pCoarse }, { b: 6, buf: coarseBuf }, { b: 7, buf: coarseTmp }, { b: 8, buf: kernBuf },
    ], cw * ch);
    this.dispatch('blurV', [
      { b: 0, buf: pCoarse }, { b: 6, buf: coarseTmp }, { b: 7, buf: coarseOut }, { b: 8, buf: kernBuf },
    ], cw * ch);

    // 上采样
    this.dispatch('upsample', [
      { b: 0, buf: pMain }, { b: 13, buf: coarseOut }, { b: 14, buf: bgBuf },
    ], N);

    // 残差
    this.dispatch('residual', [
      { b: 0, buf: pMain }, { b: 15, buf: corrBuf }, { b: 16, buf: bgBuf },
      { b: 17, buf: diffBuf }, { b: 18, buf: scoreBuf },
    ], N);

    const diff = await this.readF32(diffBuf, N);
    const score = await this.readF32(scoreBuf, N);

    for (const b of [pMain, pCoarse, corrBuf, coarseBuf, coarseTmp, coarseOut, kernBuf, bgBuf, diffBuf, scoreBuf]) b.destroy();
    return { diff, score, ms: performance.now() - tStart };
  }
}

export async function createGpuBackend(): Promise<GpuBackend | null> {
  return GpuBackend.create();
}
