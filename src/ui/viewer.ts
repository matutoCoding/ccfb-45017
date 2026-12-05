/** 图像查看器: 相机图 + 真值框 + 检测框 + 掩膜叠加, 支持滚轮缩放/拖拽平移 */
import { h } from './dom';
import type { DetectionResult, Trial } from '../core/types';
import { computeMapping } from '../core/model';

export interface OverlayOptions {
  trial?: Trial | null;
  detection?: DetectionResult | null;
  showTruth?: boolean;
  showDet?: boolean;
  showMask?: boolean;
  /** false 时只画匹配到真值的检测框(隐藏误检框) */
  showFp?: boolean;
  selectedTruthId?: string | null;
}

export class ImageViewer {
  readonly root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private imgCanvas: HTMLCanvasElement | null = null;
  private maskCanvas: HTMLCanvasElement | null = null;
  private W = 0;
  private H = 0;
  private scale = 1;
  private fit = 1;
  private panX = 0;
  private panY = 0;
  private zoom = 1;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private overlays: OverlayOptions = {};
  private ro: ResizeObserver;
  private zoomLabel: HTMLElement;

  constructor() {
    this.canvas = h('canvas', { class: 'viewer-canvas' }) as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.zoomLabel = h('span', { class: 'viewer-zoom', text: '100%' });
    const toolbar = h('div', { class: 'viewer-toolbar' }, [
      h('button', { class: 'viewer-btn', title: '放大', onclick: () => this.zoomBy(1.25) }, '+'),
      h('button', { class: 'viewer-btn', title: '缩小', onclick: () => this.zoomBy(1 / 1.25) }, '−'),
      h('button', { class: 'viewer-btn viewer-btn-text', title: '适应窗口', onclick: () => this.fitView() }, '适应'),
      this.zoomLabel,
    ]);
    const viewport = h('div', { class: 'viewer-viewport' }, [this.canvas]);
    this.root = h('div', { class: 'viewer' }, [toolbar, viewport]);

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      this.zoomAt(mx, my, factor);
    }, { passive: false });
    this.canvas.addEventListener('mousedown', (e) => {
      this.dragging = true; this.lastX = e.clientX; this.lastY = e.clientY;
      this.canvas.style.cursor = 'grabbing';
    });
    window.addEventListener('mouseup', () => { this.dragging = false; this.canvas.style.cursor = 'grab'; });
    this.canvas.addEventListener('mousemove', (e) => {
      if (!this.dragging) return;
      this.panX += e.clientX - this.lastX;
      this.panY += e.clientY - this.lastY;
      this.lastX = e.clientX; this.lastY = e.clientY;
      this.render();
    });
    this.canvas.style.cursor = 'grab';

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(viewport);
    requestAnimationFrame(() => this.resize());
  }

  private viewportSize(): [number, number] {
    const vp = this.canvas.parentElement!;
    return [vp.clientWidth, vp.clientHeight];
  }

  private resize(): void {
    const [cw, ch] = this.viewportSize();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, cw * dpr);
    this.canvas.height = Math.max(1, ch * dpr);
    this.canvas.style.width = `${cw}px`;
    this.canvas.style.height = `${ch}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.W) this.fitView(false);
    this.render();
  }

  setImage(rgba: Uint8ClampedArray, W: number, H: number): void {
    this.W = W; this.H = H;
    this.imgCanvas = document.createElement('canvas');
    this.imgCanvas.width = W; this.imgCanvas.height = H;
    const ictx = this.imgCanvas.getContext('2d')!;
    const copy = new Uint8ClampedArray(rgba.length);
    copy.set(rgba);
    const imgData = new ImageData(copy, W, H);
    ictx.putImageData(imgData, 0, 0);
    this.maskCanvas = null;
    this.fitView();
  }

  setMask(mask: Uint8Array | null, W: number, H: number, color: [number, number, number] = [248, 113, 113]): void {
    if (!mask) { this.maskCanvas = null; this.render(); return; }
    this.maskCanvas = document.createElement('canvas');
    this.maskCanvas.width = W; this.maskCanvas.height = H;
    const mctx = this.maskCanvas.getContext('2d')!;
    const img = mctx.createImageData(W, H);
    for (let i = 0; i < mask.length; i++) {
      if (mask[i]) {
        img.data[i * 4] = color[0]; img.data[i * 4 + 1] = color[1]; img.data[i * 4 + 2] = color[2];
        img.data[i * 4 + 3] = 110;
      }
    }
    mctx.putImageData(img, 0, 0);
    this.render();
  }

  setOverlays(o: OverlayOptions): void { this.overlays = o; this.render(); }

  fitView(redraw = true): void {
    if (!this.W) return;
    const [cw, ch] = this.viewportSize();
    this.fit = Math.min(cw / this.W, ch / this.H);
    this.zoom = 1;
    this.scale = this.fit;
    this.panX = (cw - this.W * this.scale) / 2;
    this.panY = (ch - this.H * this.scale) / 2;
    this.updateZoomLabel();
    if (redraw) this.render();
  }

  zoomBy(f: number): void {
    const [cw, ch] = this.viewportSize();
    this.zoomAt(cw / 2, ch / 2, f);
  }

  private zoomAt(mx: number, my: number, f: number): void {
    const newZoom = Math.min(40, Math.max(0.5, this.zoom * f));
    const realF = newZoom / this.zoom;
    // 保持光标下的图像点不动
    const imgX = (mx - this.panX) / this.scale;
    const imgY = (my - this.panY) / this.scale;
    this.zoom = newZoom;
    this.scale = this.fit * this.zoom;
    this.panX = mx - imgX * this.scale;
    this.panY = my - imgY * this.scale;
    this.updateZoomLabel();
    this.render();
  }

  private updateZoomLabel(): void { this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`; }

  destroy(): void { this.ro.disconnect(); }

  render(): void {
    const [cw, ch] = this.viewportSize();
    const ctx = this.ctx;
    ctx.fillStyle = '#0b0e14';
    ctx.fillRect(0, 0, cw, ch);
    if (!this.imgCanvas) {
      ctx.fillStyle = '#475569';
      ctx.font = '14px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('暂无图像 —— 请在成像页拍摄', cw / 2, ch / 2);
      return;
    }
    ctx.save();
    ctx.translate(this.panX, this.panY);
    ctx.scale(this.scale, this.scale);
    ctx.imageSmoothingEnabled = this.zoom < 6;
    ctx.drawImage(this.imgCanvas, 0, 0);
    if (this.overlays.showMask && this.maskCanvas) {
      ctx.globalAlpha = 0.85;
      ctx.drawImage(this.maskCanvas, 0, 0);
      ctx.globalAlpha = 1;
    }
    this.drawOverlays(ctx);
    ctx.restore();
  }

  private camBBox(trial: Trial, d: Trial['defects'][number]): [number, number, number, number] {
    const m = computeMapping(trial.panel, trial.imaging);
    const half = 0.5 * Math.hypot(d.sizeX, d.sizeY) + 6;
    const u0 = (d.cx - half - m.ox) / m.kx;
    const u1 = (d.cx + half - m.ox) / m.kx;
    const v0 = (d.cy - half - m.oy) / m.ky;
    const v1 = (d.cy + half - m.oy) / m.ky;
    return [Math.min(u0, u1), Math.min(v0, v1), Math.max(u0, u1), Math.max(v0, v1)];
  }

  private drawOverlays(ctx: CanvasRenderingContext2D): void {
    const o = this.overlays;
    const lw = 2 / this.scale; // 线宽恒定
    // 真值框(绿虚线; 漏检黄)
    if (o.showTruth && o.trial) {
      const det = o.detection;
      const missed = new Set(det?.missedTruthIds ?? []);
      o.trial.defects.forEach((d, i) => {
        const [x0, y0, x1, y1] = this.camBBox(o.trial!, d);
        const isMissed = missed.has(d.id);
        const selected = o.selectedTruthId === d.id;
        ctx.strokeStyle = isMissed ? '#facc15' : '#34d399';
        ctx.lineWidth = (selected ? 3.5 : 2) / this.scale;
        ctx.setLineDash([7 / this.scale, 5 / this.scale]);
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
        ctx.setLineDash([]);
        this.label(ctx, `T${i + 1}${isMissed ? ' 漏检' : ''}`, x0, y0 - 4 / this.scale, isMissed ? '#facc15' : '#34d399');
      });
    }
    // 检测框
    if (o.showDet && o.detection) {
      // 适应窗口(低缩放)时只画框不画文字标签, 避免数百组件标签堆叠; 放大后显示
      const labelZoomed = this.scale >= 0.5;
      for (const c of o.detection.components) {
        const matched = !!c.matchedTruthId;
        if (o.showFp === false && !matched) continue;
        ctx.strokeStyle = matched ? '#22d3ee' : '#f87171';
        ctx.lineWidth = 1.8 / this.scale;
        ctx.strokeRect(c.x0, c.y0, c.x1 - c.x0 + 1, c.y1 - c.y0 + 1);
        if (labelZoomed) {
          this.label(ctx, `#${c.id} ${c.area}px`, c.x0, c.y1 + 12 / this.scale, matched ? '#22d3ee' : '#f87171');
        }
      }
    }
  }

  private label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
    const fs = 12 / this.scale;
    ctx.font = `${fs}px system-ui`;
    const w = ctx.measureText(text).width;
    const pad = 3 / this.scale;
    ctx.fillStyle = 'rgba(8,12,20,0.78)';
    ctx.fillRect(x - pad, y - fs - pad, w + pad * 2, fs + pad * 2);
    ctx.fillStyle = color;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, x, y);
  }
}
