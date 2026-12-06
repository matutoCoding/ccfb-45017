// 应用运行时：优先 WebGPU（GpuEngine + WGSL），不可用时回退 CPU 参考管线。
// 两条路径产出相同的 CaptureBundle / DetectBundle，页面无需感知后端。
import { GpuEngine, probeWebGPU, type CaptureImages, type GpuDetectResult } from '../gpu/engine';
import { captureCPU, detectCPU, type CpuFrame } from '../core/pipeline-cpu';
import { linearRGBToRGBA } from '../ui/viewer';
import type {
  CameraParams, ColorPreset, DetectParams, DefectInstance, GpuStatus,
  PanelSpec, PreprocessParams,
} from '../core/types';
import type { CameraGeometry } from '../core/model';

export interface CaptureBundle {
  width: number;
  height: number;
  rawRGBA: Uint8ClampedArray;
  procRGBA: Uint8ClampedArray;
  captureMs: number;
  geometry: CameraGeometry;
  backend: 'webgpu' | 'cpu';
  cpuFrame?: CpuFrame;
}

export interface DetectBundle {
  components: GpuDetectResult['components'];
  mask?: Uint8Array;
  sigma: number;
  threshold: number;
  detectMs: number;
  diff: Float32Array;
  backend: 'webgpu' | 'cpu';
}

export interface CaptureArgs {
  panel: PanelSpec;
  defects: DefectInstance[];
  cam: CameraParams;
  prep: PreprocessParams;
  grayCode: number;
  preset: ColorPreset;
}

export class Runtime {
  engine: GpuEngine | null = null;
  status: GpuStatus;

  private constructor(status: GpuStatus) { this.status = status; }

  static async create(): Promise<Runtime> {
    const status = await probeWebGPU();
    const rt = new Runtime(status);
    if (status.available) {
      try {
        rt.engine = await GpuEngine.create(undefined, 'webgpu');
        rt.status = { ...status, backend: 'webgpu', device: rt.engine.device.label || status.device };
      } catch (e) {
        rt.engine = null;
        rt.status = {
          available: false, backend: 'cpu',
          reason: `WebGPU 初始化失败，已切换 CPU 参考管线：${e instanceof Error ? e.message : String(e)}`,
        };
      }
    } else {
      rt.status = { ...status, backend: 'cpu' };
    }
    return rt;
  }

  get backend(): 'webgpu' | 'cpu' { return this.engine ? 'webgpu' : 'cpu'; }

  async capture(args: CaptureArgs): Promise<CaptureBundle> {
    if (this.engine) {
      const c: CaptureImages = await this.engine.capture(args);
      return {
        width: c.width, height: c.height,
        rawRGBA: c.rawRGBA, procRGBA: c.procRGBA,
        captureMs: c.captureMs, geometry: c.geometry, backend: 'webgpu',
      };
    }
    const frame = captureCPU({
      panel: args.panel, defects: args.defects, cam: args.cam, prep: args.prep,
      grayCode: args.grayCode, preset: args.preset,
    });
    return {
      width: frame.width, height: frame.height,
      rawRGBA: linearRGBToRGBA(frame.rawRGB, frame.width, frame.height),
      procRGBA: linearRGBToRGBA(frame.procRGB, frame.width, frame.height),
      captureMs: frame.captureMs, geometry: frame.geometry, backend: 'cpu', cpuFrame: frame,
    };
  }

  async detect(params: DetectParams, cap: CaptureBundle): Promise<DetectBundle> {
    if (this.engine) {
      const r = await this.engine.detect(params);
      return {
        components: r.components, mask: r.mask, sigma: r.sigma, threshold: r.threshold,
        detectMs: r.detectMs, diff: r.diff, backend: 'webgpu',
      };
    }
    const frame = cap.cpuFrame!;
    const r = detectCPU(frame.gray, cap.width, cap.height, params);
    return {
      components: r.components, mask: r.mask, sigma: r.sigma, threshold: r.threshold,
      detectMs: r.detectMs, diff: r.diff, backend: 'cpu',
    };
  }

  clearDetectCache(): void { this.engine?.clearDiffCache(); }

  dispose(): void { this.engine?.dispose(); }
}
