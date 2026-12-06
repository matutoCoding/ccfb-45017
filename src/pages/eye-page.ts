// 页面 5：人眼对比 —— 按 SEMU/JND 标准计算可见度，与检测结果逐缺陷比对；灰阶/色偏巡检
import type { AppContext } from '../app/context';
import type { SemuResult } from '../core/types';
import { COLOR_PRESETS } from '../core/types';
import { SEMU_JND_K, channelCodes, codeToLinear, defectCodeDelta, nativeCodeDelta, semuLevel } from '../core/model';
import { matchDetections, buildSemuRows } from '../core/evaluate';
import { h, button, sliderRow, selectRow, toast } from '../ui/dom';
import { ImageViewer } from '../ui/viewer';
import { drawLineChart, drawBarChart, type ChartSeries } from '../ui/charts';

/** 渲染“人眼直视面板”的干净视图（无相机摩尔纹/噪声，亚像素已空间融合） */
function renderHumanView(canvas: HTMLCanvasElement, ctx: AppContext, gray: number, presetId: string): void {
  const panel = ctx.currentPanel();
  const preset = COLOR_PRESETS.find((p) => p.id === presetId) ?? COLOR_PRESETS[0];
  const set = ctx.state.testSet;
  const W = canvas.width, H = canvas.height;
  const c = canvas.getContext('2d')!;
  const img = c.createImageData(W, H);
  const pad = 18;
  const scale = Math.min((W - pad * 2) / panel.widthMm, (H - pad * 2) / panel.heightMm);
  const pw = panel.widthMm * scale, ph = panel.heightMm * scale;
  const ox = (W - pw) / 2, oy = (H - ph) / 2;
  const base = channelCodes(gray, preset);
  const defects = set?.defects ?? [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      let r = 0, g = 0, b = 0;
      if (x >= ox && x <= ox + pw && y >= oy && y <= oy + ph) {
        const ux = (x - ox) / scale - panel.widthMm / 2;
        const uy = (y - oy) / scale - panel.heightMm / 2;
        const delta = defectCodeDelta(defects, ux, uy) + nativeCodeDelta(ux, uy, panel);
        r = codeToLinear(base[0] + delta, panel.gamma);
        g = codeToLinear(base[1] + delta, panel.gamma);
        b = codeToLinear(base[2] + delta, panel.gamma);
      } else {
        r = 0.02; g = 0.03; b = 0.05;
      }
      const enc = (v: number) => Math.round(255 * Math.pow(Math.min(1, Math.max(0, v)), 1 / 2.2));
      img.data[idx] = enc(r); img.data[idx + 1] = enc(g); img.data[idx + 2] = enc(b); img.data[idx + 3] = 255;
    }
  }
  c.putImageData(img, 0, 0);
}

export function mountEyePage(ctx: AppContext, root: HTMLElement): void {
  const humanCanvas = h('canvas', { class: 'mini-canvas', width: '720', height: '380' }) as HTMLCanvasElement;
  const camCanvas = h('canvas', { class: 'viewer' }) as HTMLCanvasElement;
  const camViewer = new ImageViewer(camCanvas);
  const chartCanvas = h('canvas', { class: 'chart-box' }) as HTMLCanvasElement;
  const colorChartCanvas = h('canvas', { class: 'chart-box' }) as HTMLCanvasElement;

  const thresholdSlider = sliderRow({
    label: 'SEMU 人眼可见阈值', value: ctx.state.eyeThreshold, min: 0.3, max: 3, step: 0.1,
    format: (v) => `SEMU ≥ ${v.toFixed(1)}（1.0 = JND 刚好可察觉）`,
    onChange: (v) => { ctx.state.eyeThreshold = v; refreshTable(); refreshAgreement(); renderCamMarks(); },
  });

  const graySlider = sliderRow({
    label: '当前巡检灰阶', value: ctx.state.gray, min: 16, max: 255, step: 1, format: (v) => `G${v}`,
    onChange: (v) => { ctx.state.gray = v; renderHuman(); },
  });
  const presetSel = selectRow<string>({
    label: '色偏条件', value: ctx.state.colorPresetId,
    options: COLOR_PRESETS.map((p) => ({ value: p.id, label: p.name })),
    onChange: (v) => { ctx.state.colorPresetId = v; renderHuman(); },
  });

  const agreeBanner = h('div', { class: 'kpi-banner pass' });
  const tableWrap = h('div', { class: 'table-wrap', style: 'max-height:520px' });
  const sweepStatus = h('div', { class: 'ctrl-hint' }, '点击下方按钮跑灰阶/色偏巡检（WGSL 批量成像）');

  function currentRows(): SemuResult[] {
    const last = ctx.state.last;
    if (!last) return [];
    // 用当前阈值重算（检测命中不变）
    return last.testSet.defects.map((d) => {
      const base = last.semu.find((s) => s.truthId === d.id)!;
      const visible = base.semu >= ctx.state.eyeThreshold;
      return { ...base, humanVisible: visible, agreement: visible === base.detectorFound };
    });
  }

  function refreshAgreement(): void {
    const rows = currentRows();
    if (!rows.length) { agreeBanner.className = 'kpi-banner'; agreeBanner.replaceChildren(h('span', { class: 'muted' }, '暂无数据，请先成像')); return; }
    const visible = rows.filter((r) => r.humanVisible).length;
    const found = rows.filter((r) => r.detectorFound).length;
    const agree = rows.filter((r) => r.agreement).length;
    const missVisible = rows.filter((r) => r.humanVisible && !r.detectorFound).length;
    const detectInvisible = rows.filter((r) => !r.humanVisible && r.detectorFound).length;
    const rate = agree / rows.length;
    agreeBanner.className = `kpi-banner ${rate >= 0.9 ? 'pass' : 'fail'}`;
    agreeBanner.replaceChildren(
      h('div', {}, h('div', { class: 'stat-label' }, '人机判定一致率'), h('div', { class: 'kpi-big' }, `${(rate * 100).toFixed(0)}%`)),
      h('div', { style: 'flex:1;min-width:220px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 18px' },
        h('div', { class: 'kv' }, h('dt', {}, '人眼可见(SEMU≥阈值)'), h('dd', { class: 'warn-text' }, `${visible}/${rows.length}`)),
        h('div', { class: 'kv' }, h('dt', {}, '检测器命中'), h('dd', { class: 'accent-text' }, `${found}/${rows.length}`)),
        h('div', { class: 'kv' }, h('dt', {}, '人眼可见但漏检'), h('dd', { class: 'bad-text' }, String(missVisible))),
        h('div', { class: 'kv' }, h('dt', {}, '人眼不可见但检出'), h('dd', { class: 'ok-text' }, String(detectInvisible))),
      ),
      h('div', { class: 'muted', style: 'font-size:12px;max-width:260px' },
        'SEMU=(ΔL/L)·√S / 0.008，S 为缺陷面积 mm²；低灰阶 gamma 放大 Weber 对比，SEMU 显著升高。'),
    );
  }

  function refreshTable(): void {
    const rows = currentRows();
    if (!rows.length) { tableWrap.replaceChildren(h('div', { class: 'empty-hint' }, '请先在成像页拍摄')); return; }
    const sorted = [...rows].sort((a, b) => b.semu - a.semu);
    const trs = sorted.map((r) => {
      const d = ctx.state.last!.testSet.defects.find((q) => q.id === r.truthId)!;
      const lvl = semuLevel(r.semu);
      return h('tr', {},
        h('td', { class: 'mono' }, r.truthId.replace(/^(kpi-|acc-|ts-[a-z0-9]+-)/, '')),
        h('td', {}, h('span', { class: `pill ${d.kind === 'point' ? 'pill-dark' : d.kind === 'line' ? 'pill-warn' : 'pill-bright'}` }, d.kind)),
        h('td', { class: 'num mono' }, `${(r.weberContrast * 100).toFixed(2)}%`),
        h('td', { class: 'num mono' }, r.areaMm2.toFixed(1)),
        h('td', { class: 'num mono', style: `color:${lvl.color};font-weight:700` }, r.semu >= 999 ? '>999' : r.semu.toFixed(1)),
        h('td', {}, h('span', { class: `pill ${r.humanVisible ? 'pill-warn' : 'pill-ok'}` }, r.humanVisible ? '人眼可见' : '低于JND')),
        h('td', {}, h('span', { class: `pill ${r.detectorFound ? 'pill-ok' : 'pill-bad'}` }, r.detectorFound ? '已检出' : '漏检')),
        h('td', {}, r.agreement ? h('span', { class: 'ok-text' }, '✓ 一致') : h('span', { class: 'bad-text' }, '✗ 分歧')),
      );
    });
    tableWrap.replaceChildren(h('table', { class: 'data' },
      h('thead', {}, h('tr', {}, h('th', {}, '真值'), h('th', {}, '类型'), h('th', { class: 'num' }, 'Weber 对比'), h('th', { class: 'num' }, '面积 mm²'), h('th', { class: 'num' }, 'SEMU'), h('th', {}, '人眼判定'), h('th', {}, '检测'), h('th', {}, '一致性'))),
      h('tbody', {}, ...trs)));
  }

  function renderHuman(): void {
    renderHumanView(humanCanvas, ctx, ctx.state.gray, ctx.state.colorPresetId);
  }

  function renderCamMarks(): void {
    const last = ctx.state.last;
    if (!last) return;
    const rows = currentRows();
    const rowById = new Map(rows.map((r) => [r.truthId, r]));
    const g = last.cap.geometry;
    const marks = last.testSet.defects.map((d) => {
      const r = rowById.get(d.id);
      const x = last.cap.width / 2 + d.cxMm / g.mmPerPx;
      const y = last.cap.height / 2 + d.cyMm / g.mmPerPx;
      let color = '#94a3b8';
      if (r) {
        if (r.humanVisible && r.detectorFound) color = '#34d399';
        else if (r.humanVisible && !r.detectorFound) color = '#ef4444';
        else if (!r.humanVisible && r.detectorFound) color = '#fbbf24';
      }
      return { x, y, color, shape: 'cross' as const, label: r && r.humanVisible && !r.detectorFound ? d.id.replace(/^(kpi-|acc-|ts-[a-z0-9]+-)/, '') : undefined };
    });
    camViewer.show(last.cap.procRGBA, last.cap.width, last.cap.height, [], marks);
  }

  async function applyConditionAndShoot(): Promise<void> {
    ctx.state.testSet = null;
    await ctx.runEvaluation();
    renderHuman(); refreshAgreement(); refreshTable(); renderCamMarks();
    toast(`已按 G${ctx.state.gray} / ${ctx.currentPreset().name} 重新成像`, 'ok');
  }

  // ---------- 灰阶巡检曲线（批量） ----------
  async function runGraySweep(): Promise<void> {
    const panel = ctx.currentPanel();
    const baseSet = ctx.state.testSet ?? ctx.ensureDefaultTestSet();
    const cam = ctx.state.cam;
    const prep = ctx.state.prep;
    const detParams = { ...ctx.state.det };
    const preset = ctx.currentPreset();
    const grays = [24, 40, 64, 96, 128, 192, 255];
    const semuPts: { x: number; y: number }[] = [];
    const missPts: { x: number; y: number }[] = [];
    sweepStatus.textContent = '灰阶巡检中…（每档一次 WGSL 成像）';
    for (const gray of grays) {
      const ts = { ...baseSet, grayCode: gray, id: `sweep-${gray}` };
      const cap = await ctx.batchCapture({ panel, defects: ts.defects, cam, prep, grayCode: gray, preset });
      const det = await ctx.runtime.detect(detParams, cap);
      const match = matchDetections(det.components, ts.defects, cap.geometry, cap.width, cap.height);
      const semuRows = buildSemuRows(ts.defects, match, gray, preset, panel, ctx.state.eyeThreshold);
      const semuAvg = semuRows.reduce((s, r) => s + Math.min(r.semu, 500), 0) / semuRows.length;
      const miss = match.missedTruthIds.length / ts.defects.length;
      semuPts.push({ x: gray, y: semuAvg });
      missPts.push({ x: gray, y: miss });
      sweepStatus.textContent = `灰阶 ${gray}：SEMU 均值 ${semuAvg.toFixed(0)}，漏检率 ${(miss * 100).toFixed(1)}%`;
    }
    const series: ChartSeries[] = [
      { name: 'SEMU 均值', color: '#a78bfa', points: semuPts, axis: 'right', width: 2.5 },
      { name: '漏检率', color: '#f87171', points: missPts, axis: 'left', width: 2.5 },
    ];
    drawLineChart(chartCanvas, {
      xLabel: '灰阶 code', yLeftLabel: '漏检率', yRightLabel: 'SEMU 均值（截断500）',
      series, leftPercent: true, xTicks: grays, yLeftMax: 1,
    });
    sweepStatus.textContent = '灰阶巡检完成：低灰阶 SEMU 显著升高（人眼更敏感）；曲线为当前检测参数下的漏检率。';
    toast('灰阶巡检曲线已生成', 'ok');
  }

  // ---------- 色偏对比（柱状） ----------
  async function runColorSweep(): Promise<void> {
    const panel = ctx.currentPanel();
    const baseSet = ctx.state.testSet ?? ctx.ensureDefaultTestSet();
    const cam = ctx.state.cam;
    const prep = ctx.state.prep;
    const detParams = { ...ctx.state.det };
    const gray = ctx.state.gray;
    const items: { label: string; value: number; color?: string; sub?: string }[] = [];
    for (const p of COLOR_PRESETS) {
      const ts = { ...baseSet, colorPresetId: p.id };
      const cap = await ctx.batchCapture({ panel, defects: ts.defects, cam, prep, grayCode: gray, preset: p });
      const det = await ctx.runtime.detect(detParams, cap);
      const match = matchDetections(det.components, ts.defects, cap.geometry, cap.width, cap.height);
      const rows = buildSemuRows(ts.defects, match, gray, p, panel, ctx.state.eyeThreshold);
      const visibleRatio = rows.filter((r) => r.humanVisible).length / rows.length;
      items.push({ label: p.name.replace(/（.*?）/g, ''), value: visibleRatio, color: p.id === 'neutral' ? '#38bdf8' : '#f472b6', sub: `漏检 ${(match.missedTruthIds.length / ts.defects.length * 100).toFixed(0)}%` });
    }
    drawBarChart(colorChartCanvas, items, { percent: true, yLabel: '人眼可见比例' });
    toast('色偏巡检完成', 'ok');
  }

  const formulaCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, 'SEMU 人眼可见度模型'), h('span', { class: 'tag' }, 'JND / SEMU')),
    h('div', { class: 'card-body' },
      h('div', { class: 'two-col-text' },
        h('div', {},
          h('div', { style: 'font-family:var(--mono);font-size:14px;color:#7dd3fc;margin-bottom:8px' }, 'SEMU = (ΔL / L) · √S / 0.008'),
          h('div', {}, 'ΔL/L 为缺陷相对背景的 Weber 对比度（线性亮度）；S 为缺陷几何面积（mm²）；常数 0.008 来自 JND 对比度关系 C_JND = 0.008/√S。SEMU ≥ 1 表示达到人眼刚好可察觉（JND）。'),
        ),
        h('div', {},
          h('div', { style: 'font-family:var(--mono);font-size:13px;color:var(--warn);margin-bottom:8px' }, '低灰阶 → γ 放大相对对比 → SEMU 升高'),
          h('div', {}, '驱动码经 γ≈2.2 映射为亮度：L∝(G/255)^γ，缺陷码偏移 ΔG 在低灰阶产生更大的 ΔL/L；色偏通道增益/偏移进一步改变可见度。'),
        ),
      ),
      h('hr', { class: 'hr' }),
      thresholdSlider.row,
      h('div', { class: 'btn-row', style: 'margin-top:6px' },
        button('🔬 应用当前灰阶/色偏并重新成像', () => { void applyConditionAndShoot(); }, 'primary'),
        button('📉 跑灰阶巡检曲线', () => { void runGraySweep(); }, 'ghost'),
        button('🎨 跑色偏对比', () => { void runColorSweep(); }, 'ghost'),
      ),
      h('div', { class: 'ctrl-hint', style: 'margin-top:8px' }, sweepStatus),
    ),
  );

  const humanCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '人眼所见（面板直视渲染）'), h('span', { class: 'tag' }, '无相机畸变/噪声')),
    h('div', { class: 'card-body tight' }, h('div', { class: 'viewer-wrap' }, humanCanvas)),
    h('div', { class: 'card-body', style: 'padding-top:0' }, graySlider.row, presetSel),
  );
  const camCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '相机成像 + 人机判定标记'), h('span', { class: 'tag' }, '绿=一致命中 红=可见漏检 黄=机器独检')),
    h('div', { class: 'card-body tight' }, h('div', { class: 'viewer-wrap' }, camCanvas)));

  const tableCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '逐缺陷 SEMU 与判定对比'), h('span', { class: 'spacer' }), h('span', { class: 'run-pill' }, '按 SEMU 降序')),
    h('div', { class: 'card-body tight' }, tableWrap),
  );
  const chartCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '灰阶巡检：SEMU vs 漏检率'), h('span', { class: 'tag' }, 'WGSL 批量')),
    h('div', { class: 'card-body' }, chartCanvas));
  const colorCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '色偏条件下人眼可见比例'), h('span', { class: 'tag' }, 'G128')),
    h('div', { class: 'card-body' }, colorChartCanvas));

  root.append(
    agreeBanner,
    h('div', { class: 'grid grid-main-side-2' },
      h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, humanCard, camCard, tableCard),
      h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, formulaCard, chartCard, colorCard),
    ),
  );

  renderHuman();
  if (ctx.state.last) { refreshAgreement(); refreshTable(); renderCamMarks(); }
  else {
    tableWrap.replaceChildren(h('div', { class: 'empty-hint' }, h('span', { class: 'big' }, '👁'), '请先在成像页拍摄一帧，或', h('div', { style: 'margin-top:12px' }, button('立即成像并对比', () => { void ctx.runEvaluation().then(() => { refreshAgreement(); refreshTable(); renderCamMarks(); renderHuman(); }); }, 'primary'))));
  }
  // 初始空图表
  drawLineChart(chartCanvas, { xLabel: '灰阶', yLeftLabel: '漏检率', series: [] });
  drawBarChart(colorChartCanvas, [], { yLabel: '可见比例' });
}
