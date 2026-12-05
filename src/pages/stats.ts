/** 页面 6: 统计分析 —— 漏检/误检统计、参数对比曲线、运行记录(IndexedDB) */
import { h, btn, card, badge, toast, selectField, progressBar, table } from '../ui/dom';
import { lineChart, barChart, compactNum } from '../ui/charts';
import { state } from '../state';
import { runEvaluation } from '../core/eval';
import { generateBenchmarkTrials } from '../core/generator';
import { defaultPanels, ABS_THRESHOLD_SWEEP, THRESHOLD_SWEEP, TARGET_MISS_RATE, TARGET_4K_DETECT_MS } from '../core/defaults';
import { saveRunRecord, idb } from '../db';
import type { EvalRunRecord, Trial } from '../core/types';

/** 统计页曲线使用的阈值范围(避开超低阈值下连通域碎片化的极端区) */
const PAGE_ABS_SWEEP = [0.0024, 0.0028, 0.003, 0.0035, 0.004, 0.005, 0.006, 0.008];

const CHART_COLORS = ['#38bdf8', '#f59e0b', '#34d399', '#f87171', '#a78bfa', '#f472b6'];

function buildTrials(mode: 'quick' | 'full', seed: number): Trial[] {
  const all = generateBenchmarkTrials(defaultPanels(), seed);
  if (mode === 'full') return all;
  const pids = ['panel-4k-stripe', 'panel-fhd-diamond', 'panel-2k-stripe'];
  const out: Trial[] = [];
  for (const pid of pids) {
    for (const g of [32, 128, 255]) {
      const t = all.find((x) => x.panel.id === pid && x.gray === g && !x.name.includes('组B'));
      if (t) out.push(t);
    }
    const b = all.find((x) => x.panel.id === pid && x.gray === 64 && x.name.includes('组B'));
    if (b) out.push(b);
  }
  return out;
}

function downloadCsv(name: string, csv: string): void {
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function renderStatsPage(root: HTMLElement): void | (() => void) {
  const page = h('div', { class: 'page' });
  const seedInput = h('input', { class: 'input mono', type: 'number', value: 45017, style: { width: '120px' } }) as HTMLInputElement;
  const modeSel = selectField('试验规模', 'quick', [
    { value: 'quick', label: '快速 12 试验(约 1-2 分钟)' },
    { value: 'full', label: '完整 30 试验 / 620 真值' },
  ], () => {});

  const kpiHost = h('div', { class: 'grid grid-4' });
  const sweepChart = h('canvas', { class: 'canvas-chart' });
  const grayChart = h('canvas', { class: 'canvas-chart' });
  const typeChart = h('canvas', { class: 'canvas-chart' });
  const progHost = h('div');
  const runTableHost = h('div');
  const historyChart = h('canvas', { class: 'canvas-chart' });
  const historyHost = h('div');
  const overlaySel = new Set<string>();
  let lastRecord: EvalRunRecord | null = null;

  const runBtn = btn('📊 运行统计评估', async () => {
    runBtn.disabled = true;
    progHost.innerHTML = '';
    const pb = progressBar(0, '初始化…');
    progHost.appendChild(pb);
    const fill = pb.querySelector('.progress-fill') as HTMLElement;
    const label = pb.querySelector('.progress-label') as HTMLElement;
    try {
      const mode = (modeSel.querySelector('select') as HTMLSelectElement).value as 'quick' | 'full';
      const seed = Number(seedInput.value) || 45017;
      const trials = buildTrials(mode, seed);
      const thresholds = state.detect.thresholdMode === 'absolute' ? PAGE_ABS_SWEEP : THRESHOLD_SWEEP;
      const result = await runEvaluation(trials, state.backend, { ...state.detect }, {
        thresholds, seed,
        onProgress: (p) => { fill.style.width = `${Math.round(p.done / p.total * 100)}%`; label.textContent = `${p.done}/${p.total} · ${p.message}`; },
      });

      const rec: EvalRunRecord = {
        id: `run-${Date.now().toString(36)}`,
        createdAt: Date.now(), seed, trialCount: trials.length,
        params: { ...state.detect }, thresholds,
        metrics: result.records, sweep: result.sweep,
        summary: result.summary,
      };
      await saveRunRecord(rec);
      lastRecord = rec;
      await state.refreshRuns();
      renderKpi(rec); renderCharts(rec); renderRunTable(); renderHistory();
      toast(`评估完成: 漏检率 ${(rec.summary.missRate * 100).toFixed(2)}% (${rec.summary.totalMiss}/${rec.summary.totalTruth})`, rec.summary.meetsMissTarget ? 'ok' : 'err');
    } catch (e) {
      toast('评估失败: ' + (e instanceof Error ? e.message : String(e)), 'err');
      console.error(e);
    } finally {
      runBtn.disabled = false;
    }
  }, 'primary');

  const csvBtn = btn('导出本次 CSV', () => {
    if (!lastRecord) { toast('请先运行评估', 'warn'); return; }
    const lines = ['threshold,missRate,fn,fp'];
    for (const s of lastRecord.sweep ?? []) lines.push(`${s.threshold},${(s.missRate * 100).toFixed(3)},${s.fn},${s.fpTotal}`);
    lines.push('', 'trial,gray,is4k,nTruth,tp,fn,fp,missRate,detectMs');
    for (const m of lastRecord.metrics) lines.push(`${m.name.replace(/,/g, ' ')},${m.gray},${m.is4k ? 1 : 0},${m.nTruth},${m.tp},${m.fn},${m.fp},${(m.missRate * 100).toFixed(2)},${m.timingMs.toFixed(0)}`);
    downloadCsv(`mura-stats-${lastRecord.id}.csv`, lines.join('\n'));
  }, 'ghost');

  function renderKpi(rec: EvalRunRecord): void {
    kpiHost.innerHTML = '';
    const s = rec.summary;
    const fpPerImg = rec.metrics.reduce((a, m) => a + m.fp, 0) / Math.max(1, rec.metrics.length);
    kpiHost.append(
      kpi('漏检率(真值缺陷)', `${(s.missRate * 100).toFixed(2)}%`, s.meetsMissTarget ? 'ok' : 'bad', `目标 < ${TARGET_MISS_RATE * 100}% · ${s.totalMiss}/${s.totalTruth}`),
      kpi('漏检 / 检出', `${s.totalMiss} / ${s.totalTruth - s.totalMiss}`, s.totalMiss === 0 ? 'ok' : 'warn', `试验 ${rec.trialCount} 个 · 种子 ${rec.seed}`),
      kpi('误检组件', String(s.totalFp), s.totalFp < rec.trialCount * 20 ? 'ok' : 'warn', `约 ${fpPerImg.toFixed(1)} 个/图`),
      kpi('4K 最大检测耗时', `${Math.round(s.maxDetectMs4k)} ms`, s.meetsTimeTarget ? 'ok' : 'warn', `目标 < ${TARGET_4K_DETECT_MS}ms · ${s.backend}`),
    );
  }

  function renderCharts(rec: EvalRunRecord): void {
    requestAnimationFrame(() => {
      const sw = rec.sweep ?? [];
      lineChart(sweepChart, {
        height: 320, xLabel: '阈值(绝对归一化 / 相对分数)', yLabel: '漏检率', yFmt: (y) => `${(y * 100).toFixed(0)}%`,
        yMin: 0, yMax: Math.max(0.05, ...sw.map((s) => s.missRate)) * 1.15, markers: true,
        thresholdLine: TARGET_MISS_RATE, thresholdColor: '#f87171',
        series: [
          { name: '漏检率', color: '#38bdf8', points: sw.map((s) => ({ x: s.threshold, y: s.missRate })) },
          { name: '误检总数(右轴)', color: '#f59e0b', yAxis: 'right', dashed: true, points: sw.map((s) => ({ x: s.threshold, y: s.fpTotal })) },
        ],
        yLabelRight: '误检组件数',
        yFmtRight: compactNum,
      });
      const byGray = new Map<number, { n: number; fn: number; fp: number }>();
      for (const m of rec.metrics) {
        const g = byGray.get(m.gray) ?? { n: 0, fn: 0, fp: 0 };
        g.n += m.nTruth; g.fn += m.fn; g.fp += m.fp; byGray.set(m.gray, g);
      }
      const grayItems = [...byGray].sort((a, b) => a[0] - b[0]).map(([g, v]) => ({
        label: String(g), value: v.n ? (v.fn / v.n) * 100 : 0, color: v.fn ? '#f87171' : '#34d399', sub: `FP ${v.fp}`,
      }));
      barChart(grayChart, grayItems, { height: 260, yFmt: (y) => `${y.toFixed(1)}%`, max: Math.max(5, ...grayItems.map((i) => i.value)) });

      const types = ['point', 'line', 'block'] as const;
      const typeItems = types.map((t) => {
        let n = 0, m = 0;
        for (const r of rec.metrics) { n += r.byType[t].n; m += r.byType[t].missed; }
        return { label: t === 'point' ? '点Mura' : t === 'line' ? '线Mura' : '块Mura', value: n ? (m / n) * 100 : 0, color: CHART_COLORS[types.indexOf(t)], sub: `${m}/${n}` };
      });
      barChart(typeChart, typeItems, { height: 260, yFmt: (y) => `${y.toFixed(1)}%`, max: 100 });
    });
  }

  function renderRunTable(): void {
    runTableHost.innerHTML = '';
    const rows = state.runs.slice(0, 20).map((r) => ({
      time: new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false }),
      scale: String(r.trialCount),
      params: `T=${r.params.threshold} · bg=${r.params.bgSigma} · minArea=${r.params.minArea} · ${r.params.thresholdMode === 'absolute' ? '绝对' : '相对'}`,
      miss: h('span', { class: r.summary.meetsMissTarget ? '' : '', style: { color: r.summary.meetsMissTarget ? 'var(--ok)' : 'var(--bad)', fontWeight: 700 }, text: `${(r.summary.missRate * 100).toFixed(2)}% (${r.summary.totalMiss}/${r.summary.totalTruth})` }),
      fp: String(r.summary.totalFp),
      ms: r.summary.maxDetectMs4k ? `${Math.round(r.summary.maxDetectMs4k)}` : '—',
      verdict: r.summary.meetsMissTarget && r.summary.meetsTimeTarget ? badge('达标', 'ok') : badge('未达标', 'warn'),
      ops: h('div', { class: 'btn-row', style: { gap: '4px' } }, [
        h('button', { class: 'btn btn-sm ghost', title: '载入该参数到检测页', onclick: () => { state.detect = { ...r.params }; state.persistSettings(); toast('已载入历史参数, 可到检测页使用', 'ok'); } }, '载入'),
        h('button', { class: 'btn btn-sm ghost', title: '叠加漏检曲线', onclick: () => {
          if (overlaySel.has(r.id)) overlaySel.delete(r.id); else overlaySel.add(r.id);
          renderHistory();
        } }, overlaySel.has(r.id) ? '✓ 曲线' : '曲线'),
        h('button', { class: 'btn btn-sm btn-danger', title: '删除记录', onclick: async () => {
          await idb.delete('runs', r.id); state.runs = state.runs.filter((x) => x.id !== r.id); overlaySel.delete(r.id);
          renderRunTable(); renderHistory(); toast('记录已删除', 'info');
        } }, '删'),
      ]),
    }));
    runTableHost.appendChild(card('评估记录 (IndexedDB, 最近 20 条)', [
      table(
        [
          { key: 'time', label: '时间' }, { key: 'scale', label: '试验', align: 'center' },
          { key: 'params', label: '参数' }, { key: 'miss', label: '漏检率' },
          { key: 'fp', label: '误检', align: 'right' }, { key: 'ms', label: '4Kms', align: 'right' },
          { key: 'verdict', label: '判定' }, { key: 'ops', label: '操作' },
        ],
        rows, { maxHeight: 320 },
      ),
    ]));
  }

  function renderHistory(): void {
    historyHost.innerHTML = '';
    const selected = state.runs.filter((r) => overlaySel.has(r.id) && r.sweep?.length);
    if (!selected.length) {
      historyHost.appendChild(h('div', { class: 'note', text: '在下方记录表点击「曲线」选择历史运行, 在此叠加不同参数的漏检率对比曲线。' }));
      return;
    }
    requestAnimationFrame(() => {
      lineChart(historyChart, {
        height: 320, xLabel: '阈值', yLabel: '漏检率', yFmt: (y) => `${(y * 100).toFixed(1)}%`,
        yMin: 0, markers: true, thresholdLine: TARGET_MISS_RATE,
        series: selected.map((r, i) => ({
          name: `${new Date(r.createdAt).toLocaleTimeString('zh-CN', { hour12: false })} T=${r.params.threshold} bg=${r.params.bgSigma}`,
          color: CHART_COLORS[i % CHART_COLORS.length],
          points: (r.sweep ?? []).map((s) => ({ x: s.threshold, y: s.missRate })),
        })),
      });
    });
    historyHost.appendChild(historyChart);
  }

  const controlCard = card('评估配置', [
    h('div', { class: 'row' }, [
      h('label', { class: 'field', style: { flex: 1 } }, [h('span', { class: 'field-label', text: '随机种子' }), seedInput]),
      modeSel,
    ]),
    h('div', { class: 'note', text: `当前检测参数: ${state.detect.thresholdMode === 'absolute' ? '绝对' : '相对'} T=${state.detect.threshold} · bgSigma=${state.detect.bgSigma} · minArea=${state.detect.minArea}。可在检测页调整后返回。` }),
    h('div', { class: 'btn-row' }, [runBtn, csvBtn]),
    progHost,
    h('div', { class: 'note' }, [
      '验收标准(用户指标): 真值缺陷漏检率 < 2%; 单张 4K 面板图检测 ≤ 1s。',
      h('br'),
      '基准数据集由程序生成: 3 块面板(4K 条状 / FHD 钻石 / 2K 条状) × 2 组缺陷 × 5 灰阶 = 30 试验、620 个带真值缺陷, 覆盖点/线/块 × 亮/暗。',
    ]),
  ]);

  const kpiCardHost = h('div', {}, [kpiHost]);
  const chartsCard = card('参数对比曲线与分布', [
    h('h4', { style: { fontSize: '13.5px' }, text: '阈值扫描: 漏检率 vs 误检数 (当前参数)' }),
    sweepChart,
    h('div', { class: 'grid grid-2' }, [
      h('div', {}, [h('h4', { style: { fontSize: '13.5px', marginBottom: '8px' }, text: '各灰阶漏检率' }), grayChart]),
      h('div', {}, [h('h4', { style: { fontSize: '13.5px', marginBottom: '8px' }, text: '各缺陷类型漏检率' }), typeChart]),
    ]),
  ]);
  const historyCard = card('历史参数对比', [historyHost, historyChart].filter(Boolean) as HTMLElement[]);

  page.append(
    h('div', { class: 'row', style: { justifyContent: 'space-between' } }, [
      h('div', {}, [h('h2', { style: { fontSize: '19px' }, text: '统计分析' }), h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' }, text: '漏检率/误检统计、不同参数对比曲线、运行记录持久化(IndexedDB)。' })]),
      badge(`后端: ${state.session.backendKind}`, state.session.backendKind === 'webgpu' ? 'info' : 'warn'),
    ]),
    controlCard,
    kpiCardHost,
    chartsCard,
    historyCard,
    runTableHost,
  );
  root.appendChild(page);

  // 初始空 KPI
  kpiHost.append(
    kpi('漏检率', '—', 'neutral', '运行评估后显示'),
    kpi('漏检 / 检出', '—', 'neutral', ''),
    kpi('误检组件', '—', 'neutral', ''),
    kpi('4K 检测耗时', '—', 'neutral', ''),
  );
  renderRunTable();
  renderHistory();

  const unsub = state.subscribe(() => { renderRunTable(); });
  return () => unsub();
}

function kpi(label: string, value: string, tone: string, foot: string): HTMLElement {
  return h('div', { class: 'kpi' }, [
    h('div', { class: 'kpi-label', text: label }),
    h('div', { class: `kpi-value ${tone === 'neutral' ? '' : tone}`, text: value }),
    h('div', { class: 'kpi-foot', text: foot }),
  ]);
}
