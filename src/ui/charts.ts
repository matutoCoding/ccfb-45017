/** 轻量 Canvas 图表: 折线(多序列) 与柱状图, 自动 DPR 缩放 */

export interface LineSeries {
  name: string;
  color: string;
  points: { x: number; y: number }[];
  dashed?: boolean;
  yAxis?: 'left' | 'right';
}

export interface LineChartOpts {
  series: LineSeries[];
  xLabel?: string;
  yLabel?: string;
  yLabelRight?: string;
  xFmt?: (x: number) => string;
  yFmt?: (y: number) => string;
  yFmtRight?: (y: number) => string;
  yMin?: number;
  yMax?: number;
  yMinRight?: number;
  yMaxRight?: number;
  height?: number;
  legend?: boolean;
  markers?: boolean;
  thresholdLine?: number;
  thresholdColor?: string;
}

export function compactNum(y: number): string {
  const a = Math.abs(y);
  if (a >= 1_000_000) return `${(y / 1_000_000).toFixed(1)}M`;
  if (a >= 10_000) return `${Math.round(y / 1000)}k`;
  if (a >= 1000) return `${(y / 1000).toFixed(1)}k`;
  return String(Math.round(y * 100) / 100);
}

const PALETTE = ['#38bdf8', '#f59e0b', '#34d399', '#f87171', '#a78bfa', '#f472b6'];

export function lineChart(canvas: HTMLCanvasElement, o: LineChartOpts): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = canvas.clientWidth || 600;
  const H = o.height ?? 300;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  const ml = 56, mr = o.yLabelRight ? 70 : 18, mt = 16, mb = 38;
  const pw = W - ml - mr, ph = H - mt - mb;

  const allX = o.series.flatMap((s) => s.points.map((p) => p.x));
  const xMin = Math.min(...allX), xMax = Math.max(...allX);
  const left = o.series.filter((s) => s.yAxis !== 'right');
  const right = o.series.filter((s) => s.yAxis === 'right');
  const yVals = (ss: LineSeries[]) => ss.flatMap((s) => s.points.map((p) => p.y));
  const ly = yVals(left), ry = yVals(right);
  const y0 = o.yMin ?? (ly.length ? Math.min(0, ...ly) : 0);
  const y1 = o.yMax ?? (ly.length ? Math.max(...ly) * 1.08 : 1);
  const yr0 = o.yMinRight ?? (ry.length ? Math.min(0, ...ry) : 0);
  const yr1 = o.yMaxRight ?? (ry.length ? Math.max(...ry) * 1.08 : 1);

  const X = (x: number) => ml + ((x - xMin) / Math.max(1e-9, xMax - xMin)) * pw;
  const Y = (y: number) => mt + ph - ((y - y0) / Math.max(1e-9, y1 - y0)) * ph;
  const YR = (y: number) => mt + ph - ((y - yr0) / Math.max(1e-9, yr1 - yr0)) * ph;

  // 网格 + 左 Y 刻度
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  const ticks = 5;
  for (let i = 0; i <= ticks; i++) {
    const yv = y0 + ((y1 - y0) * i) / ticks;
    const yp = Y(yv);
    ctx.strokeStyle = 'rgba(148,163,184,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(ml, yp); ctx.lineTo(ml + pw, yp); ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(o.yFmt ? o.yFmt(yv) : yv.toFixed(2), ml - 8, yp);
  }
  if (right.length) {
    const rf = o.yFmtRight ?? compactNum;
    for (let i = 0; i <= ticks; i++) {
      const yv = yr0 + ((yr1 - yr0) * i) / ticks;
      const yp = YR(yv);
      ctx.fillStyle = '#f0abfc';
      ctx.textAlign = 'left';
      ctx.fillText(rf(yv), ml + pw + 8, yp);
    }
  }
  // X 刻度(取约 6 个)
  ctx.textAlign = 'center';
  const xt = 6;
  for (let i = 0; i <= xt; i++) {
    const xv = xMin + ((xMax - xMin) * i) / xt;
    const xp = X(xv);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(o.xFmt ? o.xFmt(xv) : String(Number(xv.toFixed(3))), xp, mt + ph + 16);
  }
  if (o.xLabel) {
    ctx.fillStyle = '#cbd5e1'; ctx.font = '12px system-ui';
    ctx.fillText(o.xLabel, ml + pw / 2, H - 4);
  }
  if (o.yLabel) {
    ctx.save();
    ctx.translate(14, mt + ph / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = '#cbd5e1'; ctx.font = '12px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(o.yLabel, 0, 0); ctx.restore();
  }
  if (o.yLabelRight) {
    ctx.save();
    ctx.translate(W - 10, mt + ph / 2); ctx.rotate(Math.PI / 2);
    ctx.fillStyle = '#f0abfc'; ctx.font = '12px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(o.yLabelRight, 0, 0); ctx.restore();
  }

  // 目标线
  if (o.thresholdLine != null) {
    const yp = Y(o.thresholdLine);
    ctx.strokeStyle = o.thresholdColor ?? '#f87171';
    ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(ml, yp); ctx.lineTo(ml + pw, yp); ctx.stroke();
    ctx.setLineDash([]);
  }

  // 序列
  o.series.forEach((s, si) => {
    const color = s.color || PALETTE[si % PALETTE.length];
    const yFn = s.yAxis === 'right' ? YR : Y;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash(s.dashed ? [5, 4] : []);
    ctx.beginPath();
    s.points.forEach((p, i) => {
      const xp = X(p.x), yp = yFn(p.y);
      if (i === 0) ctx.moveTo(xp, yp); else ctx.lineTo(xp, yp);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    if (o.markers) {
      for (const p of s.points) {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(X(p.x), yFn(p.y), 3, 0, Math.PI * 2); ctx.fill();
      }
    }
  });

  if (o.legend !== false && o.series.length) {
    let lx = ml + 8;
    const ly = mt + 4;
    ctx.font = '12px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (const s of o.series) {
      ctx.strokeStyle = s.color || PALETTE[o.series.indexOf(s) % PALETTE.length];
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 18, ly); ctx.stroke();
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(s.name, lx + 24, ly);
      lx += ctx.measureText(s.name).width + 44;
    }
  }
}

export interface BarItem { label: string; value: number; color?: string; sub?: string }

export function barChart(canvas: HTMLCanvasElement, items: BarItem[], opts: { height?: number; yFmt?: (y: number) => string; max?: number } = {}): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = canvas.clientWidth || 600;
  const H = opts.height ?? 260;
  canvas.width = W * dpr; canvas.height = H * dpr;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);
  const ml = 48, mr = 12, mt = 14, mb = 46;
  const pw = W - ml - mr, ph = H - mt - mb;
  const max = opts.max ?? Math.max(1e-6, ...items.map((i) => i.value)) * 1.15;
  ctx.font = '11px system-ui';
  for (let i = 0; i <= 4; i++) {
    const yv = (max * i) / 4;
    const yp = mt + ph - (yv / max) * ph;
    ctx.strokeStyle = 'rgba(148,163,184,0.14)';
    ctx.beginPath(); ctx.moveTo(ml, yp); ctx.lineTo(ml + pw, yp); ctx.stroke();
    ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(opts.yFmt ? opts.yFmt(yv) : yv.toFixed(2), ml - 8, yp);
  }
  const bw = Math.min(64, (pw / items.length) * 0.62);
  items.forEach((it, i) => {
    const cx = ml + (pw / items.length) * (i + 0.5);
    const bh = (it.value / max) * ph;
    const yp = mt + ph - bh;
    const grad = ctx.createLinearGradient(0, yp, 0, mt + ph);
    const c = it.color || '#38bdf8';
    grad.addColorStop(0, c);
    grad.addColorStop(1, c + '55');
    ctx.fillStyle = grad;
    const r = 4;
    ctx.beginPath();
    ctx.roundRect(cx - bw / 2, yp, bw, bh, [r, r, 0, 0]);
    ctx.fill();
    ctx.fillStyle = '#e2e8f0'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.font = '12px system-ui';
    ctx.fillText(opts.yFmt ? opts.yFmt(it.value) : String(Number(it.value.toFixed(2))), cx, yp - 3);
    ctx.fillStyle = '#94a3b8'; ctx.font = '11px system-ui';
    const label = it.label.length > 8 ? it.label.slice(0, 7) + '…' : it.label;
    ctx.fillText(label, cx, mt + ph + 14);
    if (it.sub) { ctx.fillStyle = '#64748b'; ctx.fillText(it.sub, cx, mt + ph + 28); }
  });
}
