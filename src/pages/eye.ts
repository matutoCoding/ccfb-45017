/** 页面 5: 人眼对比 —— SEMU 可见度模型 vs 检测结果, 灰阶/色偏扫描与一致性 */
import { h, btn, card, badge, toast, slider, selectField, progressBar, table } from '../ui/dom';
import { lineChart } from '../ui/charts';
import { state } from '../state';
import { computeSemu, colorLumaFactor, COLOR_PRESETS } from '../core/model';
import { GRAY_SWEEP } from '../core/defaults';
import { detectFromMaps } from '../core/detect';
import type { DefectSpec } from '../core/types';

interface EyePoint { gray: number; semu: number; eye: boolean; det: boolean; type: DefectSpec['type']; defectId: string }
interface EyeAnalysis {
  points: EyePoint[];
  byGray: { gray: number; eyeRate: number; detRecall: number; semuByType: Record<string, number> }[];
  agreement: { both: number; eyeOnly: number; detOnly: number; neither: number; total: number; agreeRate: number };
  gray: number;
}

async function runEyeAnalysis(onProgress: (p: number, msg: string) => void): Promise<EyeAnalysis> {
  const panel = state.currentPanel();
  const set = state.currentSet();
  if (!set || !set.defects.length) throw new Error('当前缺陷集为空');
  const points: EyePoint[] = [];
  const byGray: EyeAnalysis['byGray'] = [];
  const detectParams = { ...state.detect };

  for (let gi = 0; gi < GRAY_SWEEP.length; gi++) {
    const gray = GRAY_SWEEP[gi];
    onProgress(gi / GRAY_SWEEP.length, `灰阶 ${gray} 成像与检测…`);
    const imaging = { ...state.imaging };
    const trial = state.buildTrial(gray, imaging);
    const out = await state.backend.capture(trial);
    const r = await state.backend.computeResidual(out.corrected, out.width, out.height, detectParams.bgSigma);
    const det = detectFromMaps({ diff: r.diff, score: r.score }, trial, detectParams, { background: r.ms }, state.backend.kind);
    const missed = new Set(det.missedTruthIds);
    const lf = colorLumaFactor(imaging);

    const semuByType: Record<string, number[]> = { point: [], line: [], block: [] };
    let eyeCount = 0, detCount = 0;
    for (const d of set.defects) {
      const s = computeSemu(panel, d, gray, state.semu, lf);
      const detHit = !missed.has(d.id);
      if (s.visible) eyeCount++;
      if (detHit) detCount++;
      semuByType[d.type].push(s.semu);
      points.push({ gray, semu: s.semu, eye: s.visible, det: detHit, type: d.type, defectId: d.id });
    }
    const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
    byGray.push({
      gray,
      eyeRate: eyeCount / set.defects.length,
      detRecall: detCount / set.defects.length,
      semuByType: { point: avg(semuByType.point), line: avg(semuByType.line), block: avg(semuByType.block) },
    });
    await new Promise((r) => setTimeout(r, 0));
  }

  let both = 0, eyeOnly = 0, detOnly = 0, neither = 0;
  for (const p of points) {
    if (p.eye && p.det) both++;
    else if (p.eye && !p.det) eyeOnly++;
    else if (!p.eye && p.det) detOnly++;
    else neither++;
  }
  const total = points.length;
  onProgress(1, '完成');
  return {
    points, byGray, gray: state.gray,
    agreement: { both, eyeOnly, detOnly, neither, total, agreeRate: (both + neither) / total },
  };
}

export function renderEyePage(root: HTMLElement): void | (() => void) {
  const page = h('div', { class: 'page' });
  const chartSemu = h('canvas', { class: 'canvas-chart' }) as HTMLCanvasElement;
  const chartCompare = h('canvas', { class: 'canvas-chart' }) as HTMLCanvasElement;
  const tableHost = h('div');
  const agreeHost = h('div', { class: 'grid grid-4' });
  const progHost = h('div');
  let analysis: EyeAnalysis | null = null;
  let selectedGray = state.gray;

  const distSlider = slider({
    label: '人眼观察距离 mm', value: state.semu.viewingDistanceMm, min: 200, max: 1000, step: 10,
    format: (v) => `${v} mm`, onChange: (v) => { state.semu.viewingDistanceMm = v; state.persistSettings(); },
  });
  const calibSlider = slider({
    label: 'SEMU 标定系数 K', value: state.semu.calibK, min: 0.3, max: 3, step: 0.05,
    format: (v) => v.toFixed(2), onChange: (v) => { state.semu.calibK = v; state.persistSettings(); },
  });

  const colorHost = h('div', { class: 'btn-row' });
  for (const c of COLOR_PRESETS) {
    colorHost.appendChild(btn(c.name, () => {
      state.imaging.colorR = c.r; state.imaging.colorG = c.g; state.imaging.colorB = c.b;
      state.persistSettings();
      toast(`色偏切换: ${c.name} —— 重新运行分析生效`, 'info');
      runBtn.click();
    }, 'btn-sm ghost'));
  }

  const graySelect = selectField('明细表灰阶', selectedGray, GRAY_SWEEP.map((g) => ({ value: g, label: `${g}/255` })), (v) => {
    selectedGray = v; renderTable();
  });

  const runBtn = btn('👁 运行 SEMU × 检测对比分析', async () => {
    runBtn.disabled = true;
    progHost.innerHTML = '';
    const pb = progressBar(0, '准备…');
    progHost.appendChild(pb);
    const fill = pb.querySelector('.progress-fill') as HTMLElement;
    const label = pb.querySelector('.progress-label') as HTMLElement;
    try {
      analysis = await runEyeAnalysis((p, msg) => { fill.style.width = `${Math.round(p * 100)}%`; label.textContent = msg; });
      renderCharts(); renderAgreement(); renderTable();
      toast(`分析完成: ${analysis.agreement.total} 个(灰阶×缺陷)判定`, 'ok');
    } catch (e) {
      toast('分析失败: ' + (e instanceof Error ? e.message : String(e)), 'err');
      console.error(e);
    } finally {
      runBtn.disabled = false;
    }
  }, 'primary');

  function renderCharts(): void {
    if (!analysis) return;
    requestAnimationFrame(() => {
      lineChart(chartSemu, {
        height: 300,
        xLabel: '灰阶 (0-255)', yLabel: '平均 SEMU 指数',
        xFmt: (x) => String(Math.round(x)), yFmt: (y) => y.toFixed(1),
        thresholdLine: 1, thresholdColor: '#f87171',
        markers: true,
        series: [
          { name: '点 Mura', color: '#38bdf8', points: analysis!.byGray.map((g) => ({ x: g.gray, y: g.semuByType.point })) },
          { name: '线 Mura', color: '#f59e0b', points: analysis!.byGray.map((g) => ({ x: g.gray, y: g.semuByType.line })) },
          { name: '块 Mura', color: '#a78bfa', points: analysis!.byGray.map((g) => ({ x: g.gray, y: g.semuByType.block })) },
        ],
      });
      lineChart(chartCompare, {
        height: 280,
        xLabel: '灰阶 (0-255)', yLabel: '比例',
        xFmt: (x) => String(Math.round(x)), yFmt: (y) => `${Math.round(y * 100)}%`,
        yMin: 0, yMax: 1, markers: true,
        series: [
          { name: '人眼可见率 (SEMU≥1)', color: '#34d399', points: analysis!.byGray.map((g) => ({ x: g.gray, y: g.eyeRate })) },
          { name: '检测器召回率', color: '#38bdf8', points: analysis!.byGray.map((g) => ({ x: g.gray, y: g.detRecall })) },
        ],
      });
    });
  }

  function renderAgreement(): void {
    agreeHost.innerHTML = '';
    if (!analysis) return;
    const a = analysis.agreement;
    const cell = (label: string, num: number | string, tone: string, sub: string) =>
      h('div', { class: 'kpi' }, [h('div', { class: 'kpi-label', text: label }), h('div', { class: `kpi-value ${tone}`, text: String(num) }), h('div', { class: 'kpi-foot', text: sub })]);
    agreeHost.append(
      cell('一致判定', `${(a.agreeRate * 100).toFixed(1)}%`, 'ok', `${a.both + a.neither}/${a.total}`),
      cell('人眼可见 · 检出', a.both, 'accent', '共同确认'),
      cell('人眼可见 · 算法漏检', a.eyeOnly, a.eyeOnly > 0 ? 'bad' : 'ok', '最需关注的差距'),
      cell('人眼不可见 · 检出', a.detOnly, 'warn', '算法可能过敏感'),
    );
  }

  function renderTable(): void {
    tableHost.innerHTML = '';
    if (!analysis) return;
    const rows = analysis.points.filter((p) => p.gray === selectedGray).map((p, i) => ({
      idx: String(i + 1),
      type: badge(p.type === 'point' ? '点' : p.type === 'line' ? '线' : '块', 'info'),
      semu: h('span', { class: 'mono', style: { color: p.semu >= 1 ? 'var(--ok)' : 'var(--muted)' }, text: p.semu.toFixed(2) }),
      eye: badge(p.eye ? '可见' : '不可见', p.eye ? 'ok' : 'neutral'),
      det: badge(p.det ? '检出' : '漏检', p.det ? 'ok' : 'bad'),
      agree: p.eye === p.det ? badge('一致', 'ok') : badge('分歧', 'warn'),
    }));
    tableHost.appendChild(card(`灰阶 ${selectedGray} 逐缺陷对比 (当前缺陷集)`, [
      table([
        { key: 'idx', label: '#', width: '48px' }, { key: 'type', label: '类型' },
        { key: 'semu', label: 'SEMU', align: 'right' }, { key: 'eye', label: '人眼(SEMU)' },
        { key: 'det', label: '检测器' }, { key: 'agree', label: '一致性' },
      ], rows, { maxHeight: 360 }),
    ]));
  }

  const left = card('SEMU 人眼模型参数', [
    h('div', { class: 'semu-formula', html:
      'SEMU = K · δL/L · CSF<sub>Barten</sub>(f, L)<br>' +
      'CSF = 540·exp(−0.0016·f²·(1+100/L)^0.4) / √(1 + 12/(w²f²) + 0.06f²)<br>' +
      'δL 由缺陷对比度经面板 γ 与灰阶换算; f≈1/(2θ), θ 由缺陷尺寸/观察距离<br>' +
      'SEMU ≥ 1 判为人眼可察觉(JND 标定)' }),
    distSlider, calibSlider,
    h('div', { class: 'divider' }),
    h('div', { class: 'field-label', text: '色偏预设(点击后重新分析)' }),
    colorHost,
    h('div', { class: 'note', text: '低灰阶下同一缺陷的相对亮度对比经 gamma 放大, SEMU 升高 —— 与产线"低灰阶 Mura 更明显"一致。' }),
    runBtn, progHost, graySelect,
  ]);

  const right = h('div', { class: 'col', style: { minWidth: 0 } }, [
    agreeHost,
    card('SEMU 可见度 vs 灰阶(按缺陷类型)', [chartSemu, h('div', { class: 'note', text: '红色虚线为 SEMU=1 可见阈值; 曲线随灰阶降低而上升。' })]),
    card('人眼判定 vs 检测器召回', [chartCompare]),
    tableHost,
  ]);

  page.appendChild(h('div', { class: 'grid grid-control-view' }, [left, right]));
  root.appendChild(page);

  // 自动运行一次
  void runBtn.click();
  return () => { /* 页面切换清理 */ };
}
