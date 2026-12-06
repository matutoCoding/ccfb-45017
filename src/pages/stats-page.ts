// 页面 6：统计分析 —— KPI 门禁（漏检<2% / 4K<1s）、多参数对比曲线、IndexedDB 运行记录
import type { AppContext } from '../app/context';
import type { CurvePoint, RunRecord } from '../core/types';
import { KPI_GATE_PARAMS, LOCKED_4K_PREP } from '../core/params';
import { DEFAULT_PANEL, makeCameraParams } from '../core/model';
import { buildKpiSuite } from '../core/generate';
import { matchDetections, computeMetrics } from '../core/evaluate';
import { h, button, toast, modal, fmtMs } from '../ui/dom';
import { drawLineChart, drawBarChart, type ChartSeries } from '../ui/charts';
import * as db from '../data/db';

export function mountStatsPage(ctx: AppContext, root: HTMLElement): void {
  const gateCanvasInfo = h('div', { class: 'ctrl-hint' }, 'KPI 门禁使用独立标定参数（召回优先）与 4K 相机、60 个已知真值缺陷/种子，与检测页当前滑块无关。');
  const gateBanner = h('div', { class: 'kpi-banner' }, h('span', { class: 'muted' }, '尚未运行 KPI 门禁'));
  const gateDetail = h('div', { class: 'table-wrap', style: 'max-height:220px' });

  const missChart = h('canvas', { class: 'chart-box' }) as HTMLCanvasElement;
  const fpChart = h('canvas', { class: 'chart-box' }) as HTMLCanvasElement;
  const historyChart = h('canvas', { class: 'chart-box' }) as HTMLCanvasElement;
  const sweepStatus = h('div', { class: 'ctrl-hint' }, '将基于当前主帧（成像页/检测页最近一帧）扫描 bgσ × 阈值 k。');

  const historyWrap = h('div', { class: 'table-wrap', style: 'max-height:360px' });

  function gateStat(label: string, value: string, tone?: 'ok' | 'bad'): HTMLElement {
    return h('div', { class: `stat-card ${tone ? `tone-${tone}` : ''}` },
      h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value', style: 'font-size:22px' }, value));
  }

  async function runGate(seeds: number[]): Promise<void> {
    const panel = DEFAULT_PANEL();
    const cam = makeCameraParams('4k', 45017);
    const prep = { ...LOCKED_4K_PREP };
    let tTruth = 0, tMiss = 0, tFP = 0;
    const ms: number[] = [];
    const rows: HTMLElement[] = [];
    gateBanner.className = 'kpi-banner';
    gateBanner.replaceChildren(h('span', { class: 'spinner' }), h('span', {}, `KPI 门禁运行中（${seeds.length} 个种子 × 60 真值 · 4K WGSL）…`));
    for (const seed of seeds) {
      const suite = buildKpiSuite(panel, seed);
      const cap = await ctx.batchCapture({ panel, defects: suite.defects, cam, prep, grayCode: 128, preset: ctx.currentPreset() });
      const det = await ctx.runtime.detect(KPI_GATE_PARAMS, cap);
      const m = matchDetections(det.components, suite.defects, cap.geometry, cap.width, cap.height);
      const metrics = computeMetrics(suite.defects, det.components, m, { detectMs: det.detectMs, residualSigma: det.sigma });
      tTruth += metrics.truthCount; tMiss += metrics.missedCount; tFP += metrics.fpCount; ms.push(metrics.detectMs);
      rows.push(h('tr', {},
        h('td', { class: 'mono' }, `seed ${seed}`),
        h('td', { class: 'num' }, `${metrics.missedCount}/${metrics.truthCount}`),
        h('td', { class: 'num' }, (metrics.missRate * 100).toFixed(2) + '%'),
        h('td', { class: 'num' }, String(metrics.fpCount)),
        h('td', { class: 'num' }, fmtMs(metrics.detectMs)),
        h('td', {}, metrics.missRate < 0.02 ? h('span', { class: 'pill pill-ok' }, 'PASS') : h('span', { class: 'pill pill-bad' }, 'FAIL'))));
    }
    const missRate = tMiss / tTruth;
    const maxMs = Math.max(...ms);
    const missPass = missRate < 0.02;
    const timePass = maxMs < 1000;
    gateBanner.className = `kpi-banner ${missPass && timePass ? 'pass' : 'fail'}`;
    gateBanner.replaceChildren(
      h('div', {}, h('div', { class: 'stat-label' }, '聚合漏检率（KPI < 2%）'), h('div', { class: 'kpi-big' }, `${(missRate * 100).toFixed(2)}%`)),
      h('div', {}, h('div', { class: 'stat-label' }, '4K 检测耗时（KPI < 1s）'), h('div', { class: 'kpi-big', style: `font-size:26px;color:${timePass ? 'var(--ok)' : 'var(--bad)'}` }, fmtMs(maxMs))),
      h('div', { style: 'flex:1;min-width:200px' },
        h('div', { class: 'kv' },
          h('dt', {}, '真值总数 / 漏检'), h('dd', {}, `${tTruth} / ${tMiss}`),
          h('dt', {}, '总误检'), h('dd', {}, String(tFP)),
          h('dt', {}, '后端'), h('dd', {}, ctx.runtime.backend === 'webgpu' ? 'WebGPU/WGSL' : 'CPU 参考')),
      ),
      h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
        h('span', { class: `pill ${missPass ? 'pill-ok' : 'pill-bad'}`, style: 'font-size:13px;padding:4px 14px' }, missPass ? '✓ 漏检 KPI 达标' : '✗ 漏检未达标'),
        h('span', { class: `pill ${timePass ? 'pill-ok' : 'pill-warn'}`, style: 'font-size:13px;padding:4px 14px' }, timePass ? '✓ 耗时 KPI 达标' : '⚠ Node/软件环境耗时偏高，浏览器 GPU 更低'),
      ),
    );
    gateDetail.replaceChildren(h('table', { class: 'data' },
      h('thead', {}, h('tr', {}, h('th', {}, '种子'), h('th', { class: 'num' }, '漏检'), h('th', { class: 'num' }, '漏检率'), h('th', { class: 'num' }, '误检'), h('th', { class: 'num' }, '检测耗时'), h('th', {}, '判定'))),
      h('tbody', {}, ...rows)));

    // 保存运行记录
    const rec = await ctx.saveRunRecord({
      kind: 'benchmark', panelName: panel.name, testSetName: `KPI 门禁 ×${seeds.length} 种子`,
      grayCode: 128, colorPresetName: ctx.currentPreset().name,
      cameraSummary: '3840×2160 4K · WGSL', detectParams: { ...KPI_GATE_PARAMS },
      metrics: {
        truthCount: tTruth, detectedCount: tTruth + tFP, matchedCount: tTruth - tMiss,
        missedCount: tMiss, falsePositiveCount: tFP, missRate, fpCount: tFP,
        precision: (tTruth - tMiss) / Math.max(1, tTruth - tMiss + tFP),
        recall: 1 - missRate, detectMs: maxMs, captureMs: 0, residualSigma: 0,
      },
      note: `KPI 门禁 seeds=${seeds.join('/')}`,
    });
    renderHistory();
    toast(`KPI 门禁完成：漏检 ${(missRate * 100).toFixed(2)}%，最大检测 ${fmtMs(maxMs)}`, missPass ? 'ok' : 'err', 5000);
  }

  // ---------- 参数扫描曲线 ----------
  async function runSweep(): Promise<void> {
    if (!ctx.state.last) { toast('请先在成像/检测页生成一帧', 'warn'); return; }
    sweepStatus.textContent = '准备主帧（重新成像以保证 GPU 帧一致）…';
    await ctx.runEvaluation(); // 恢复主帧
    const last = ctx.state.last!;
    const { cap, testSet } = last;
    const bgGrid = [30, 60, 90];
    const kGrid = [2.4, 2.7, 3.0, 3.3, 3.6, 4.0];
    const missSeries: ChartSeries[] = [];
    const fpSeries: ChartSeries[] = [];
    const curvePoints: CurvePoint[] = [];
    let ci = 0;
    for (const bg of bgGrid) {
      const missPts: { x: number; y: number }[] = [];
      const fpPts: { x: number; y: number }[] = [];
      for (const k of kGrid) {
        const params = { ...ctx.state.det, bgSigma: bg, thresholdSigma: k, diffSmoothSigma: 1.0, minAreaPx: 8 };
        const det = await ctx.runtime.detect(params, cap);
        const m = matchDetections(det.components, testSet.defects, cap.geometry, cap.width, cap.height);
        const metrics = computeMetrics(testSet.defects, det.components, m, { detectMs: det.detectMs, residualSigma: det.sigma });
        missPts.push({ x: k, y: metrics.missRate });
        fpPts.push({ x: k, y: metrics.fpCount });
        curvePoints.push({ x: k, series: `bg=${bg}`, missRate: metrics.missRate, fpCount: metrics.fpCount, recall: metrics.recall, precision: metrics.precision, detectMs: metrics.detectMs });
        sweepStatus.textContent = `扫描 bg=${bg} k=${k}：漏检 ${(metrics.missRate * 100).toFixed(1)}% / 误检 ${metrics.fpCount}`;
      }
      missSeries.push({ name: `背景σ=${bg}`, color: ['#38bdf8', '#f59e0b', '#34d399'][ci], points: missPts, width: 2.2 });
      fpSeries.push({ name: `背景σ=${bg}`, color: ['#38bdf8', '#f59e0b', '#34d399'][ci], points: fpPts, dashed: true, width: 2.2 });
      ci++;
    }
    drawLineChart(missChart, { xLabel: '阈值倍数 k', yLeftLabel: '漏检率', series: missSeries, leftPercent: true, xTicks: kGrid, yLeftMax: 1, markX: 2.8, markLabel: 'KPI 工作点' });
    drawLineChart(fpChart, { xLabel: '阈值倍数 k', yLeftLabel: '误检数/帧', series: fpSeries, xTicks: kGrid });
    // 保存扫描曲线记录
    await ctx.saveRunRecord({
      kind: 'sweep', panelName: ctx.currentPanel().name, testSetName: testSet.name,
      grayCode: last.gray, colorPresetName: last.preset.name,
      cameraSummary: `${cap.width}×${cap.height}`, detectParams: { ...ctx.state.det },
      metrics: last.metrics, curve: curvePoints, note: 'bgσ × k 参数扫描',
    });
    renderHistory();
    toast('参数对比曲线已生成并保存', 'ok');
  }

  // ---------- 运行记录 ----------
  function renderHistory(): void {
    const runs = ctx.state.runs;
    if (!runs.length) { historyWrap.replaceChildren(h('div', { class: 'empty-hint' }, '暂无运行记录。运行 KPI 门禁、参数扫描或在检测页保存后，记录将出现在这里（IndexedDB）。')); return; }
    const trs = runs.slice(0, 50).map((r: RunRecord) => {
      const d = new Date(r.createdAt);
      const time = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return h('tr', {},
        h('td', { class: 'mono muted' }, time),
        h('td', {}, h('span', { class: `pill ${r.kind === 'benchmark' ? 'pill-ok' : r.kind === 'sweep' ? 'pill-dark' : 'pill-warn'}` },
          r.kind === 'benchmark' ? 'KPI门禁' : r.kind === 'sweep' ? '参数扫描' : r.kind === 'gray' ? '灰阶' : r.kind === 'color' ? '色偏' : '手动')),
        h('td', {}, r.testSetName.length > 22 ? r.testSetName.slice(0, 22) + '…' : r.testSetName),
        h('td', { class: 'num mono' }, `G${r.grayCode}`),
        h('td', { class: 'num', style: `color:${r.metrics.missRate < 0.02 ? 'var(--ok)' : 'var(--bad)'};font-weight:700` }, (r.metrics.missRate * 100).toFixed(2) + '%'),
        h('td', { class: 'num' }, String(r.metrics.fpCount)),
        h('td', { class: 'num mono' }, r.metrics.detectMs ? fmtMs(r.metrics.detectMs) : '-'),
        h('td', {}, button('删除', () => { void db.deleteRun(r.id).then(async () => { await ctx.reloadRuns(); renderHistory(); }); }, 'sm btn-danger')),
      );
    });
    historyWrap.replaceChildren(h('table', { class: 'data' },
      h('thead', {}, h('tr', {}, h('th', {}, '时间'), h('th', {}, '类型'), h('th', {}, '测试集'), h('th', { class: 'num' }, '灰阶'), h('th', { class: 'num' }, '漏检率'), h('th', { class: 'num' }, '误检'), h('th', { class: 'num' }, '检测耗时'), h('th', {}, ''))),
      h('tbody', {}, ...trs)));

    // 历史漏检率柱状图（最近 12 条）
    const recent = runs.slice(0, 12).reverse();
    drawBarChart(historyChart, recent.map((r) => ({
      label: r.kind === 'benchmark' ? '门禁' : r.kind === 'sweep' ? '扫描' : '手动',
      value: r.metrics.missRate, percent: true,
      color: r.metrics.missRate < 0.02 ? '#34d399' : '#f87171',
      sub: `${(r.createdAt % 100000).toString(36)}`,
    })), { percent: true, mark: 0.02, yLabel: '漏检率' });
  }

  const gateCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, 'KPI 门禁验收'), h('span', { class: 'tag' }, '漏检 < 2% · 4K 检测 < 1s')),
    h('div', { class: 'card-body' },
      gateBanner,
      h('div', { class: 'btn-row', style: 'margin:14px 0 10px' },
        button('▶ 运行门禁（1 种子 · 60 真值）', () => { void runGate([45017]); }, 'primary'),
        button('⏱ 完整门禁（3 种子 · 180 真值）', () => { void runGate([45017, 7, 99]); }, 'ghost'),
      ),
      gateCanvasInfo,
      h('div', { style: 'margin-top:12px' }, gateDetail),
    ),
  );

  const sweepCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '不同参数对比曲线'), h('span', { class: 'tag' }, 'bgσ × 阈值 k')),
    h('div', { class: 'card-body' },
      h('div', { class: 'btn-row', style: 'margin-bottom:12px' }, button('📈 生成参数扫描曲线', () => { void runSweep(); }, 'primary')),
      sweepStatus,
      h('div', { class: 'subsection-title', style: 'margin-top:14px' }, '漏检率 vs 阈值（按背景 σ 分系列）'),
      missChart,
      h('div', { class: 'subsection-title', style: 'margin-top:18px' }, '误检数 vs 阈值'),
      fpChart,
    ),
  );

  const historyCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '产线运行记录（IndexedDB）'), h('span', { class: 'spacer' }), h('span', { class: 'run-pill' }, `${ctx.state.runs.length} 条`),
      button('清空', () => modal('清空运行记录', '将删除 IndexedDB 中全部运行记录（面板/模板不受影响）。', [{ label: '清空', kind: 'danger', onClick: () => { void Promise.all(ctx.state.runs.map((r) => db.deleteRun(r.id))).then(async () => { await ctx.reloadRuns(); renderHistory(); toast('运行记录已清空', 'ok'); }); } }]), 'sm btn-danger')),
    h('div', { class: 'card-body' }, historyWrap,
      h('div', { class: 'subsection-title', style: 'margin-top:16px' }, '最近记录漏检率')),
    h('div', { class: 'card-body tight' }, historyChart));

  root.append(
    gateCard,
    h('div', { class: 'grid grid-2' }, sweepCard, historyCard),
  );

  renderHistory();
  drawLineChart(missChart, { xLabel: '阈值 k', yLeftLabel: '漏检率', series: [] });
  drawLineChart(fpChart, { xLabel: '阈值 k', yLeftLabel: '误检数', series: [] });
}
