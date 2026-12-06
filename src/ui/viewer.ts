// 图像查看器：RGBA 图像渲染 + 检测框/真值叠加 + 点击拾取 + 差分热力图

export interface BoxOverlay {
  x0: number; y0: number; x1: number; y1: number;
  color: string;
  label?: string;
  fill?: string;
  dashed?: boolean;
  width?: number;
}

export class ImageViewer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private rgba: Uint8ClampedArray | null = null;
  private w = 0;
  private h = 0;
  private boxes: BoxOverlay[] = [];
  private marks: { x: number; y: number; color: string; label?: string; shape?: 'cross' | 'circle' }[] = [];
  onPick: ((x: number, y: number) => void) | null = null;
  private hover: { x: number; y: number } | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('click', (e) => {
      if (!this.onPick || !this.w) return;
      const p = this.toImage(e);
      if (p) this.onPick(p.x, p.y);
    });
    canvas.addEventListener('mousemove', (e) => {
      this.hover = this.toImage(e);
      this.render();
    });
    canvas.addEventListener('mouseleave', () => { this.hover = null; this.render(); });
  }

  private toImage(e: MouseEvent): { x: number; y: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * this.w;
    const y = ((e.clientY - rect.top) / rect.height) * this.h;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
    return { x: Math.floor(x), y: Math.floor(y) };
  }

  show(rgba: Uint8ClampedArray, w: number, h: number, boxes: BoxOverlay[] = [], marks: ImageViewer['marks'] = []): void {
    if (!rgba || w <= 0 || h <= 0 || rgba.length < w * h * 4) {
      this.rgba = null; this.w = 0; this.h = 0; this.boxes = []; this.marks = [];
      this.canvas.width = 1; this.canvas.height = 1;
      this.ctx.clearRect(0, 0, 1, 1);
      return;
    }
    this.rgba = rgba; this.w = w; this.h = h; this.boxes = boxes; this.marks = marks;
    this.canvas.width = w; this.canvas.height = h;
    this.render();
  }

  setOverlays(boxes: BoxOverlay[], marks: ImageViewer['marks'] = []): void {
    this.boxes = boxes; this.marks = marks; this.render();
  }

  render(): void {
    const { ctx, canvas, w, h } = this;
    if (!this.rgba || !w) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    const data = new Uint8ClampedArray(this.rgba.buffer as ArrayBuffer, this.rgba.byteOffset, w * h * 4);
    const img = new ImageData(data, w, h);
    ctx.putImageData(img, 0, 0);
    const lw = Math.max(1.6, w / 700);
    const fs = Math.max(11, w / 90);
    ctx.lineWidth = lw;
    ctx.font = `${fs}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    ctx.textBaseline = 'bottom';
    for (const b of this.boxes) {
      if (b.fill) {
        ctx.fillStyle = b.fill;
        ctx.fillRect(b.x0, b.y0, b.x1 - b.x0 + 1, b.y1 - b.y0 + 1);
      }
      ctx.strokeStyle = b.color;
      ctx.lineWidth = b.width ?? lw;
      ctx.setLineDash(b.dashed ? [lw * 3, lw * 2] : []);
      ctx.strokeRect(b.x0 + 0.5, b.y0 + 0.5, b.x1 - b.x0, b.y1 - b.y0);
      ctx.setLineDash([]);
      if (b.label) {
        const text = b.label;
        const tw = ctx.measureText(text).width;
        const ly = Math.max(0, b.y0 - fs - 4);
        ctx.fillStyle = b.color;
        ctx.fillRect(b.x0, ly, tw + 8, fs + 4);
        ctx.fillStyle = '#0b0e14';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, b.x0 + 4, ly + (fs + 4) / 2 + 0.5);
        ctx.textBaseline = 'bottom';
      }
    }
    for (const m of this.marks) {
      const r = Math.max(5, w / 220);
      ctx.strokeStyle = m.color; ctx.lineWidth = lw * 1.2;
      if (m.shape === 'circle') {
        ctx.beginPath(); ctx.arc(m.x, m.y, r, 0, Math.PI * 2); ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(m.x - r, m.y); ctx.lineTo(m.x + r, m.y);
        ctx.moveTo(m.x, m.y - r); ctx.lineTo(m.x, m.y + r);
        ctx.stroke();
      }
      if (m.label) {
        ctx.fillStyle = m.color; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
        ctx.fillText(m.label, m.x + r + 2, m.y - r);
      }
    }
    if (this.hover) {
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1;
      ctx.strokeRect(this.hover.x + 0.5, this.hover.y + 0.5, 1, 1);
    }
  }
}

/** 差分热力图：蓝(负/暗)→黑(0)→红(正/亮)，按 sigma 归一化 */
export function drawDiffHeatmap(canvas: HTMLCanvasElement, diff: Float32Array, w: number, h: number, sigma: number): void {
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const scale = 1 / (Math.max(sigma, 1e-4) * 4);
  for (let i = 0; i < w * h; i++) {
    const v = Math.max(-1, Math.min(1, diff[i] * scale));
    const idx = i * 4;
    if (v >= 0) {
      img.data[idx] = Math.round(255 * Math.pow(v, 0.7));
      img.data[idx + 1] = Math.round(60 * v);
      img.data[idx + 2] = Math.round(40 * v);
    } else {
      const a = -v;
      img.data[idx] = Math.round(40 * a);
      img.data[idx + 1] = Math.round(90 * a);
      img.data[idx + 2] = Math.round(255 * Math.pow(a, 0.7));
    }
    img.data[idx + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

/** 把线性 float RGB（W*H*3）编码为显示用 RGBA（与 WGSL tonemap 同曲线） */
export function linearRGBToRGBA(rgb: Float32Array, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) {
      const v = Math.min(1, Math.max(0, rgb[i * 3 + c]));
      const enc = Math.pow(v, 1 / 2.2) * 1.06 - 0.012;
      out[i * 4 + c] = Math.round(255 * Math.min(1, Math.max(0, enc)));
    }
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** 灰度 Float32 → RGBA（用于 CPU 回退时的预处理图展示） */
export function grayToRGBA(gray: Float32Array, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < gray.length; i++) { if (gray[i] < mn) mn = gray[i]; if (gray[i] > mx) mx = gray[i]; }
  const span = mx - mn || 1;
  for (let i = 0; i < gray.length; i++) {
    const v = Math.pow((gray[i] - mn) / span, 1 / 2.2);
    const b = Math.round(255 * v);
    out[i * 4] = b; out[i * 4 + 1] = b; out[i * 4 + 2] = b; out[i * 4 + 3] = 255;
  }
  return out;
}
