// 轻量 Canvas 图表：多系列折线（支持右轴）+ 柱状图，无第三方依赖

export interface ChartSeries {
  name: string;
  color: string;
  points: { x: number; y: number }[];
  axis?: 'left' | 'right';
  dashed?: boolean;
  width?: number;
}

export interface LineChartOpts {
  xLabel: string;
  yLeftLabel: string;
  yRightLabel?: string;
  series: ChartSeries[];
  xTicks?: number[];
  yLeftMax?: number;
  yRightMax?: number;
  /** 左轴按百分比 0..1 渲染 */
  leftPercent?: boolean;
  markX?: number;
  markLabel?: string;
}

const COLORS = ['#38bdf8', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#fb7185', '#facc15'];

export function seriesColor(i: number): string { return COLORS[i % COLORS.length]; }

function setupCanvas(canvas: HTMLCanvasElement, heightCss: number): { ctx: CanvasRenderingContext2D; W: number; H: number } {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = canvas.clientWidth || canvas.parentElement?.clientWidth || 800;
  const H = heightCss;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, W, H };
}

export function drawLineChart(canvas: HTMLCanvasElement, opts: LineChartOpts): void {
  const { ctx, W, H } = setupCanvas(canvas, 320);
  ctx.clearRect(0, 0, W, H);
  const M = { l: 58, r: opts.yRightLabel ? 58 : 18, t: 18, b: 42 };
  const pw = W - M.l - M.r;
  const ph = H - M.t - M.b;

  const allX = opts.series.flatMap((s) => s.points.map((p) => p.x));
  const xMin = Math.min(...allX), xMax = Math.max(...allX);
  const xSpan = xMax - xMin || 1;
  const leftPts = opts.series.filter((s) => (s.axis ?? 'left') === 'left').flatMap((s) => s.points.map((p) => p.y));
  const rightPts = opts.series.filter((s) => s.axis === 'right').flatMap((s) => s.points.map((p) => p.y));
  const lMax = opts.yLeftMax ?? (leftPts.length ? Math.max(...leftPts) * 1.15 : 1);
  const rMax = opts.yRightMax ?? (rightPts.length ? Math.max(...rightPts) * 1.15 : 1);
  const lMin = 0;

  const X = (x: number) => M.l + ((x - xMin) / xSpan) * pw;
  const YL = (y: number) => M.t + ph - ((y - lMin) / (lMax - lMin || 1)) * ph;
  const YR = (y: number) => M.t + ph - (y / (rMax || 1)) * ph;

  // 网格 + 左轴刻度
  ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
  ctx.textBaseline = 'middle';
  const gridN = 5;
  for (let i = 0; i <= gridN; i++) {
    const y = M.t + (ph * i) / gridN;
    ctx.strokeStyle = 'rgba(148,163,184,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(M.l, y); ctx.lineTo(M.l + pw, y); ctx.stroke();
    const val = lMax * (1 - i / gridN);
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(opts.leftPercent ? `${(val * 100).toFixed(0)}%` : val.toFixed(lMax >= 20 ? 0 : 2), M.l - 8, y);
  }
  // 右轴刻度
  if (opts.yRightLabel) {
    for (let i = 0; i <= gridN; i++) {
      const y = M.t + (ph * i) / gridN;
      const val = rMax * (1 - i / gridN);
      ctx.fillStyle = '#c4b5fd';
      ctx.textAlign = 'left';
      ctx.fillText(val.toFixed(rMax >= 100 ? 0 : 1), M.l + pw + 8, y);
    }
  }
  // X 刻度
  const ticks = opts.xTicks ?? Array.from(new Set(allX)).sort((a, b) => a - b);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const t of ticks) {
    const x = X(t);
    ctx.strokeStyle = 'rgba(148,163,184,0.10)';
    ctx.beginPath(); ctx.moveTo(x, M.t); ctx.lineTo(x, M.t + ph); ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(String(t), x, M.t + ph + 8);
  }
  // 轴标题
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(opts.xLabel, M.l + pw / 2, H - 14);
  ctx.save();
  ctx.translate(14, M.t + ph / 2); ctx.rotate(-Math.PI / 2);
  ctx.fillText(opts.yLeftLabel, 0, 0);
  ctx.restore();
  if (opts.yRightLabel) {
    ctx.save();
    ctx.translate(W - 12, M.t + ph / 2); ctx.rotate(Math.PI / 2);
    ctx.fillStyle = '#c4b5fd';
    ctx.fillText(opts.yRightLabel, 0, 0);
    ctx.restore();
  }

  // 标记线（如默认参数点 / 2% KPI 线）
  if (opts.markX !== undefined) {
    const x = X(opts.markX);
    ctx.strokeStyle = 'rgba(52,211,153,0.7)';
    ctx.setLineDash([5, 4]); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x, M.t); ctx.lineTo(x, M.t + ph); ctx.stroke();
    ctx.setLineDash([]);
    if (opts.markLabel) {
      ctx.fillStyle = '#34d399'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(opts.markLabel, x + 6, M.t + 2);
    }
  }

  // 系列
  for (const s of opts.series) {
    if (!s.points.length) continue;
    const Y = s.axis === 'right' ? YR : YL;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width ?? 2;
    ctx.setLineDash(s.dashed ? [6, 4] : []);
    ctx.beginPath();
    s.points.forEach((p, i) => {
      const x = X(p.x), y = Y(p.y);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    // 点
    for (const p of s.points) {
      ctx.fillStyle = s.color;
      ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), 3, 0, Math.PI * 2); ctx.fill();
    }
  }

  // 图例
  ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif';
  let lx = M.l;
  const ly = 10;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  for (const s of opts.series) {
    ctx.strokeStyle = s.color; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 18, ly); ctx.stroke();
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(s.name, lx + 22, ly);
    lx += ctx.measureText(s.name).width + 44;
    if (lx > W - 120) break;
  }
}

export interface BarItem { label: string; value: number; color?: string; sub?: string }

export function drawBarChart(canvas: HTMLCanvasElement, items: BarItem[], opts: { yLabel?: string; percent?: boolean; height?: number; mark?: number } = {}): void {
  const { ctx, W, H } = setupCanvas(canvas, opts.height ?? 260);
  ctx.clearRect(0, 0, W, H);
  const M = { l: 52, r: 16, t: 26, b: 56 };
  const pw = W - M.l - M.r, ph = H - M.t - M.b;
  const maxV = Math.max(...items.map((i) => i.value), opts.mark ?? 0) * 1.15 || 1;
  const bw = Math.min(64, pw / items.length * 0.62);
  const gap = (pw - bw * items.length) / (items.length + 1);
  ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
  for (let i = 0; i <= 4; i++) {
    const y = M.t + (ph * i) / 4;
    ctx.strokeStyle = 'rgba(148,163,184,0.14)';
    ctx.beginPath(); ctx.moveTo(M.l, y); ctx.lineTo(M.l + pw, y); ctx.stroke();
    ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const v = maxV * (1 - i / 4);
    ctx.fillText(opts.percent ? `${(v * 100).toFixed(0)}%` : v.toFixed(v >= 100 ? 0 : 1), M.l - 8, y);
  }
  if (opts.mark !== undefined) {
    const y = M.t + ph - (opts.mark / maxV) * ph;
    ctx.strokeStyle = 'rgba(239,68,68,0.8)'; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(M.l, y); ctx.lineTo(M.l + pw, y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#f87171'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillText(`KPI ${opts.percent ? (opts.mark * 100).toFixed(0) + '%' : opts.mark}`, M.l + 4, y - 2);
  }
  items.forEach((it, i) => {
    const x = M.l + gap + i * (bw + gap);
    const bh = (it.value / maxV) * ph;
    const y = M.t + ph - bh;
    const color = it.color ?? '#38bdf8';
    const grad = ctx.createLinearGradient(0, y, 0, M.t + ph);
    grad.addColorStop(0, color); grad.addColorStop(1, color + '55');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(x, y, bw, bh, [4, 4, 0, 0]);
    ctx.fill();
    ctx.fillStyle = '#e2e8f0'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillText(opts.percent ? `${(it.value * 100).toFixed(1)}%` : it.value.toFixed(2), x + bw / 2, y - 3);
    ctx.fillStyle = '#94a3b8';
    ctx.textBaseline = 'top';
    const label = it.label.length > 8 ? it.label.slice(0, 7) + '…' : it.label;
    ctx.fillText(label, x + bw / 2, M.t + ph + 8);
    if (it.sub) { ctx.fillStyle = '#64748b'; ctx.fillText(it.sub, x + bw / 2, M.t + ph + 22); }
  });
  if (opts.yLabel) {
    ctx.save(); ctx.translate(14, M.t + ph / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'center'; ctx.font = '12px sans-serif';
    ctx.fillText(opts.yLabel, 0, 0); ctx.restore();
  }
}

/** 监听容器尺寸变化自动重绘 */
export function autoRedraw(canvas: HTMLCanvasElement, draw: () => void): () => void {
  const ro = new ResizeObserver(() => draw());
  ro.observe(canvas);
  const onResize = () => draw();
  window.addEventListener('resize', onResize);
  draw();
  return () => { ro.disconnect(); window.removeEventListener('resize', onResize); };
}
