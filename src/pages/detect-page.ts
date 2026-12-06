// 页面 4：检测算法 —— 背景估计+差分+阈值+尺寸过滤，滑块实时重算（WGSL 背景/差分/平滑）
import type { AppContext } from '../app/context';
import type { DetectParams } from '../core/types';
import { KPI_GATE_PARAMS } from '../core/params';
import { h, button, sliderRow, selectRow, toast } from '../ui/dom';
import { ImageViewer, drawDiffHeatmap, type BoxOverlay } from '../ui/viewer';
import { fmtMs } from '../ui/dom';

export function mountDetectPage(ctx: AppContext, root: HTMLElement): void {
  const det = ctx.state.det;
  const canvas = h('canvas', { class: 'viewer' }) as HTMLCanvasElement;
  const viewer = new ImageViewer(canvas);
  const heatCanvas = h('canvas', { class: 'mini-canvas', style: 'width:100%;height:220px' }) as HTMLCanvasElement;

  const metricsStrip = h('div', { class: 'stat-grid' });
  const overlayToggle = { boxes: true, truth: true, fp: true };
  const toggleBar = h('div', { class: 'viewer-legend', style: 'gap:14px' });

  const runBtn = button('🔄 重新检测（应用参数）', () => { void rerun(); }, 'primary');
  const kpiBtn = button('🎯 载入 KPI 标定参数', () => {
    Object.assign(det, KPI_GATE_PARAMS);
    syncSliderValues();
    void rerun();
    toast('已载入 KPI 门禁标定参数（召回优先）', 'ok');
  }, 'ghost');
  const saveBtn = button('💾 保存本次运行到统计', () => { void saveRun(); }, 'ghost');

  let runToken = 0;
  let debounce: ReturnType<typeof setTimeout> | null = null;

  function stat(label: string, value: string, sub?: string, tone?: 'ok' | 'bad' | 'warn'): HTMLElement {
    return h('div', { class: `stat-card ${tone ? `tone-${tone}` : ''}` },
      h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value', style: 'font-size:22px' }, value),
      sub ? h('div', { class: 'stat-sub' }, sub) : null);
  }

  function buildToggleBar(): void {
    const mk = (key: keyof typeof overlayToggle, label: string, color: string) => {
      const cb = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
      cb.addEventListener('change', () => { overlayToggle[key] = cb.checked; renderOverlays(); });
      return h('label', { class: 'toggle-row', style: 'padding:0' }, cb, h('span', {}, h('span', { class: 'legend-dot', style: `background:${color}` }), label));
    };
    toggleBar.replaceChildren(
      mk('boxes', '检测框（极性色）', '#38bdf8'),
      mk('fp', '误检框（红虚线）', '#f87171'),
      mk('truth', '真值标记（绿=命中 红=漏检）', '#34d399'),
    );
  }

  function renderMetrics(): void {
    const last = ctx.state.last;
    if (!last) { metricsStrip.replaceChildren(); return; }
    const m = last.metrics;
    metricsStrip.replaceChildren(
      stat('漏检率', `${(m.missRate * 100).toFixed(2)}%`, `漏 ${m.missedCount} / 真值 ${m.truthCount}`, m.missRate < 0.02 ? 'ok' : 'bad'),
      stat('误检数 / 帧', String(m.fpCount), `检出组件 ${m.detectedCount}`, m.fpCount < 120 ? 'ok' : 'warn'),
      stat('召回 / 精确率', `${(m.recall * 100).toFixed(1)}%`, `精确 ${(m.precision * 100).toFixed(1)}%`, m.recall >= 0.98 ? 'ok' : 'warn'),
      stat('检测耗时', fmtMs(m.detectMs), `残差 σ=${m.residualSigma.toFixed(5)} · T=${last.det.threshold.toFixed(5)}`, m.detectMs < 1000 ? 'ok' : 'bad'),
    );
  }

  function renderOverlays(): void {
    const last = ctx.state.last;
    if (!last) return;
    const { cap, det: d, match, testSet } = last;
    const matchedCompIds = new Set(match.matches.map((mm) => mm.componentId));
    const matchedTruth = new Set(match.matches.map((mm) => mm.truthId));
    const boxes: BoxOverlay[] = [];
    if (overlayToggle.boxes) {
      for (const c of d.components) {
        const isFP = !matchedCompIds.has(c.id);
        if (isFP && !overlayToggle.fp) continue;
        const color = isFP ? '#f87171' : c.polarity === 'bright' ? '#fbbf24' : '#38bdf8';
        const matchRef = match.matches.find((mm) => mm.componentId === c.id);
        const truth = matchRef ? testSet.defects.find((td) => td.id === matchRef.truthId) : null;
        boxes.push({
          x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1,
          color, dashed: isFP, width: isFP ? 1.4 : 2,
          label: !isFP && truth ? truth.id.replace(/^(kpi-|acc-|ts-[a-z0-9]+-)/, '#') : (c.areaPx > 40 ? `#${c.id}` : undefined),
        });
      }
    }
    const marks: { x: number; y: number; color: string; label?: string; shape?: 'cross' | 'circle' }[] = [];
    if (overlayToggle.truth) {
      const g = cap.geometry;
      for (const td of testSet.defects) {
        const x = cap.width / 2 + td.cxMm / g.mmPerPx;
        const y = cap.height / 2 + td.cyMm / g.mmPerPx;
        const hit = matchedTruth.has(td.id);
        marks.push({ x, y, color: hit ? '#34d399' : '#ef4444', shape: 'cross', label: hit ? undefined : td.id.replace(/^(kpi-|acc-|ts-[a-z0-9]+-)/, '') });
      }
    }
    viewer.show(cap.procRGBA, cap.width, cap.height, boxes, marks);
    drawDiffHeatmap(heatCanvas, d.diff, cap.width, cap.height, d.sigma);
  }

  // ---------- 参数滑块（句柄用于程序化同步） ----------
  const handles: Record<string, ReturnType<typeof sliderRow>> = {};
  const paramBody = h('div');
  function buildParamControls(): void {
    const mk = (key: keyof DetectParams, label: string, min: number, max: number, step: number, fmt?: (v: number) => string, hint?: string) => {
      const s = sliderRow({
        label, value: det[key] as number, min, max, step, format: fmt, hint,
        onChange: (v) => { (det[key] as number) = v; scheduleRerun(); },
      });
      handles[key] = s;
      return s.row;
    };
    paramBody.replaceChildren(
      mk('bgSigma', '背景估计高斯 σ', 4, 140, 1, (v) => `${v.toFixed(0)} px`, '越大越能保留大块 Mura；过小会把块缺陷吸进背景'),
      mk('thresholdSigma', '阈值倍数 k（×残差σ）', 1.5, 8, 0.1, (v) => v.toFixed(1), '降低→漏检减少但误检增加；核心调参项'),
      mk('diffSmoothSigma', '差分平滑（匹配滤波）σ', 0, 4, 0.1, (v) => `${v.toFixed(1)} px`, '抑制斑点噪声；过大会抹掉小点'),
      selectRow({
        label: '检测极性', value: det.polarity,
        options: [{ value: 'both', label: '亮+暗（both）' }, { value: 'dark', label: '仅暗 Mura' }, { value: 'bright', label: '仅亮 Mura' }],
        onChange: (v) => { det.polarity = v as DetectParams['polarity']; void rerun(); },
      }),
      h('hr', { class: 'hr' }),
      mk('minAreaPx', '最小面积过滤', 1, 200, 1, (v) => `${v.toFixed(0)} px²`, '滤除相机噪声碎点'),
      mk('maxAreaPx', '最大面积过滤（0=不限）', 0, 50000, 100, (v) => v === 0 ? '不限' : `${v.toFixed(0)} px²`),
      mk('minLengthPx', '最小长边（0=不限）', 0, 200, 1, (v) => v === 0 ? '不限' : `${v.toFixed(0)} px`),
      mk('maxLengthPx', '最大长边（0=不限）', 0, 4000, 10, (v) => v === 0 ? '不限' : `${v.toFixed(0)} px`),
      mk('mergeGapPx', '碎片合并间距', 0, 10, 1, (v) => `${v.toFixed(0)} px`, '同一缺陷被阈值分裂后的合并距离'),
      h('div', { class: 'btn-row', style: 'margin-top:6px' }, runBtn, kpiBtn, saveBtn),
    );
  }
  function syncSliderValues(): void {
    for (const [k, s] of Object.entries(handles)) s.setValue(det[k as keyof DetectParams] as number);
    const sel = paramBody.querySelector('select.select') as HTMLSelectElement | null;
    if (sel) sel.value = det.polarity;
  }

  function scheduleRerun(): void {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => { void rerun(); }, 220);
  }

  async function rerun(): Promise<void> {
    if (!ctx.state.last) { toast('请先在成像页拍摄一帧', 'warn'); return; }
    const token = ++runToken;
    try {
      const last = await ctx.rerunDetection();
      if (!last || token !== runToken) return;
      renderMetrics(); renderOverlays(); renderTable(); renderMissList();
    } catch (e) {
      toast('检测失败：' + (e instanceof Error ? e.message : String(e)), 'err');
    }
  }

  async function saveRun(): Promise<void> {
    const last = ctx.state.last;
    if (!last) return;
    await ctx.saveRunRecord({
      kind: 'manual', panelName: ctx.currentPanel().name, testSetName: last.testSet.name,
      grayCode: last.gray, colorPresetName: last.preset.name,
      cameraSummary: `${last.cap.width}×${last.cap.height} ${ctx.state.cam.focalMm}mm f / ${ctx.state.cam.distanceMm}mm`,
      detectParams: { ...det }, metrics: last.metrics, semuRows: last.semu,
      note: '检测算法页手动调参保存',
    });
    toast('运行记录已存入 IndexedDB（统计页可查看）', 'ok');
  }

  // ---------- 组件表 / 漏检列表 ----------
  const tableWrap = h('div', { class: 'table-wrap', style: 'max-height:300px' });
  function renderTable(): void {
    const last = ctx.state.last;
    if (!last) { tableWrap.replaceChildren(h('div', { class: 'empty-hint' }, '暂无检测结果')); return; }
    const matchedComp = new Map(last.match.matches.map((mm) => [mm.componentId, mm.truthId]));
    const rows = last.det.components.slice(0, 300).map((c) => {
      const tid = matchedComp.get(c.id);
      return h('tr', {},
        h('td', { class: 'num mono' }, String(c.id)),
        h('td', {}, h('span', { class: `pill ${c.polarity === 'bright' ? 'pill-bright' : 'pill-dark'}` }, c.polarity === 'bright' ? '亮' : '暗')),
        h('td', { class: 'num mono' }, `${c.x0},${c.y0}`),
        h('td', { class: 'num mono' }, `${c.wPx}×${c.hPx}`),
        h('td', { class: 'num' }, String(c.areaPx)),
        h('td', { class: 'num mono' }, c.peakDiff.toFixed(4)),
        h('td', {}, tid ? h('span', { class: 'pill pill-ok' }, tid.replace(/^(kpi-|acc-|ts-[a-z0-9]+-)/, '')) : h('span', { class: 'pill pill-bad' }, '误检')),
      );
    });
    tableWrap.replaceChildren(h('table', { class: 'data' },
      h('thead', {}, h('tr', {}, h('th', { class: 'num' }, 'ID'), h('th', {}, '极性'), h('th', { class: 'num' }, '包围盒'), h('th', { class: 'num' }, '尺寸'), h('th', { class: 'num' }, '面积'), h('th', { class: 'num' }, '峰值残差'), h('th', {}, '匹配真值'))),
      h('tbody', {}, ...rows)));
  }

  const missList = h('div');
  function renderMissList(): void {
    const last = ctx.state.last;
    if (!last) return;
    if (!last.match.missedTruthIds.length) {
      missList.replaceChildren(h('div', { class: 'pill pill-ok', style: 'display:inline-block;padding:4px 12px' }, '✓ 全部真值缺陷均被检出'));
      return;
    }
    const items = last.match.missedTruthIds.map((id) => {
      const d = last.testSet.defects.find((q) => q.id === id)!;
      return h('div', { class: 'choice-item', style: 'padding:8px 10px' },
        h('div', { class: 'ci-main' },
          h('div', { class: 'ci-title' }, h('span', { class: `pill ${d.kind === 'point' ? 'pill-dark' : d.kind === 'line' ? 'pill-warn' : 'pill-bright'}` }, d.kind),
            h('span', { class: 'mono' }, id),
            h('span', { class: `pill ${d.polarity === 'bright' ? 'pill-bright' : 'pill-dark'}` }, d.polarity)),
          h('div', { class: 'ci-sub' }, `Δcode ${d.ampCode} · ${d.wMm.toFixed(1)}×${d.hMm.toFixed(1)}mm · SEMU ${last.semu.find((s) => s.truthId === id)?.semu.toFixed(1) ?? '-'}`)),
        h('button', { class: 'btn btn-sm', onClick: () => ctx.navigate('eye') }, '人眼页查看'));
    });
    missList.replaceChildren(...items);
  }

  // ---------- 空状态 / 布局 ----------
  const viewerCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '检测叠加视图'), h('span', { class: 'tag' }, 'WGSL 差分 + CPU 连通域'), h('span', { class: 'spacer' }), toggleBar),
    h('div', { class: 'card-body tight' }, h('div', { class: 'viewer-wrap' }, canvas, h('div', { class: 'canvas-note' }, '点击图像可拾取坐标'))),
  );
  const heatCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '差分残差热力图'), h('span', { class: 'tag' }, '蓝=暗残差 红=亮残差')),
    h('div', { class: 'card-body tight' }, heatCanvas));
  const tableCard = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, '连通域 / 检测组件'), h('span', { class: 'spacer' }), h('span', { class: 'run-pill' }, '最多显示 300 行')), h('div', { class: 'card-body tight' }, tableWrap));
  const paramCard = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, '检测参数调优'), h('span', { class: 'tag' }, '实时')), h('div', { class: 'card-body' }, paramBody));
  const missCard = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, '漏检真值清单'), h('span', { class: 'spacer' }), h('span', { class: 'run-pill', id: 'miss-count' })), h('div', { class: 'card-body' }, missList));

  root.append(
    metricsStrip,
    h('div', { class: 'grid grid-main-side' },
      h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, viewerCard, heatCard, tableCard),
      h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, paramCard, missCard,
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, '调参提示')),
          h('div', { class: 'card-body two-col-text' },
            '漏检主要来自阈值过高或面积过滤过大；误检主要来自摩尔纹/噪声残块。',
            '先降 k 与最小面积保住召回，再用差分平滑与合并间距压误检；统计页可对多组参数跑批量对比曲线。',
            '背景 σ 应与最大缺陷尺度匹配：块 Mura 越大，bgSigma 需越大。',
            '参数变化后约 0.2s 自动重算；仅阈值/过滤变化时复用 GPU 差分结果。'))),
    ),
  );

  buildToggleBar();
  buildParamControls();
  if (ctx.state.last) {
    renderMetrics(); renderOverlays(); renderTable(); renderMissList();
  } else {
    viewer.show(new Uint8ClampedArray(4), 1, 1);
    tableWrap.replaceChildren(h('div', { class: 'empty-hint' }, h('span', { class: 'big' }, '📷'), '尚未成像。请先在成像页拍摄，或立即运行一帧：', h('div', { style: 'margin-top:14px' }, button('立即拍摄并检测', () => { void ctx.runEvaluation().then(() => { renderMetrics(); renderOverlays(); renderTable(); renderMissList(); }).catch((e) => toast(String(e), 'err')); }, 'primary'))));
  }
}
