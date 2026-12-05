/** 页面 4: 检测算法 —— 背景估计/差分(WGSL) + 阈值/极性/尺寸过滤/形态学(TS) */
import { h, btn, card, badge, toast, slider, selectField, numberField, checkboxField, table, progressBar } from '../ui/dom';
import { ImageViewer } from '../ui/viewer';
import { state } from '../state';
import { detectFromMaps } from '../core/detect';
import type { DetectParams } from '../core/types';

export function renderDetectPage(root: HTMLElement): void | (() => void) {
  const page = h('div', { class: 'page' });
  const p = state.detect;

  const kpiHost = h('div', { class: 'grid grid-4' });
  const viewer = new ImageViewer();
  const tableHost = h('div');
  const missedHost = h('div');
  const timingHost = h('div', { class: 'stat-inline' });
  const paramHost = h('div', { class: 'col', style: { gap: '12px' } });
  const overlayHost = h('div', { class: 'viewer-legend' });

  let detTimer: number | undefined;
  let mapsBg = -1;
  const toggles = { truth: true, det: true, mask: false, onlyMatched: false };

  function setKpi(): void {
    kpiHost.innerHTML = '';
    const d = state.session.detection;
    const n = state.session.trial?.defects.length ?? 0;
    const missRate = d && n ? d.fn / n : 0;
    kpiHost.append(
      kpiCard('真值缺陷', String(n), 'accent', '当前试验带已知真值'),
      kpiCard('漏检率', d ? `${(missRate * 100).toFixed(1)}%` : '—', d ? (missRate < 0.02 ? 'ok' : 'bad') : 'neutral', d ? `${d.fn} / ${n} 漏检 (目标 <2%)` : '未检测'),
      kpiCard('误检组件', d ? String(d.fp) : '—', d && d.fp > 50 ? 'warn' : 'ok', '无真值重叠的连通域'),
      kpiCard('检测耗时', d ? `${Math.round(d.timingMs.total)} ms` : '—', d && d.timingMs.total < 1000 ? 'ok' : 'warn', `${state.session.backendKind} · 含背景差分+连通域`),
    );
  }

  function refreshOverlays(): void {
    const d = state.session.detection;
    viewer.setOverlays({
      trial: state.session.trial, detection: d,
      showTruth: toggles.truth, showDet: toggles.det, showMask: toggles.mask,
      showFp: !toggles.onlyMatched,
    });
    if (d) viewer.setMask(toggles.mask ? d.mask : null, d.width, d.height);
  }

  function refreshTable(): void {
    tableHost.innerHTML = '';
    missedHost.innerHTML = '';
    timingHost.innerHTML = '';
    const d = state.session.detection;
    const trial = state.session.trial;
    if (!d || !trial) return;
    const rows = d.components.slice(0, 300).map((c) => ({
      id: `#${c.id}`,
      pol: badge(c.polarity === 'bright' ? '亮' : '暗', c.polarity === 'bright' ? 'warn' : 'bad'),
      xy: `${c.cx.toFixed(0)},${c.cy.toFixed(0)}`,
      area: String(c.area),
      max: c.maxScore.toFixed(4),
      mean: c.meanScore.toFixed(4),
      match: c.matchedTruthId ? badge(`✓ ${c.matchedTruthId.slice(-5)}`, 'ok') : badge('误检', 'bad'),
    }));
    tableHost.appendChild(card(`连通域 (${d.components.length}${d.components.length > 300 ? ', 仅显示前 300' : ''})`, [
      table(
        [
          { key: 'id', label: 'ID', width: '56px' }, { key: 'pol', label: '极性' },
          { key: 'xy', label: '中心(x,y)', align: 'right' }, { key: 'area', label: '面积px', align: 'right' },
          { key: 'max', label: '峰值差分', align: 'right' }, { key: 'mean', label: '均值', align: 'right' },
          { key: 'match', label: '真值匹配' },
        ],
        rows, { maxHeight: 320, rowClass: (r) => (r.match && String((r.match as HTMLElement).textContent).includes('误检') ? 'row-fp' : '') },
      ),
    ]));

    const missedDefs = trial.defects.filter((x) => d.missedTruthIds.includes(x.id));
    missedHost.appendChild(card(`漏检真值 (${missedDefs.length})`, [
      missedDefs.length
        ? h('div', { class: 'btn-row' }, missedDefs.map((m) => badge(`${m.type === 'point' ? '点' : m.type === 'line' ? '线' : '块'}-${m.polarity === 'bright' ? '亮' : '暗'} C=${(m.contrast * 100).toFixed(1)}% @${m.cx.toFixed(0)},${m.cy.toFixed(0)}`, 'bad')))
        : h('div', { class: 'note', style: { color: 'var(--ok)' }, text: '✓ 当前参数下全部真值缺陷均被检出' }),
      d.effThreshold != null ? h('div', { class: 'note', text: `实际生效阈值 T=${d.effThreshold.toFixed(5)}${p.adaptiveK > 0 ? ` (鲁棒 σ=${(d.noiseSigmaRel ?? 0).toFixed(5)}, k=${p.adaptiveK})` : ' (固定)'}` }) : null,
    ]));

    timingHost.append(
      h('span', {}, ['背景/差分: ', h('b', { class: 'mono', text: `${d.timingMs.background.toFixed(0)} ms` })]),
      h('span', {}, ['阈值/形态学: ', h('b', { class: 'mono', text: `${d.timingMs.threshold.toFixed(0)} ms` })]),
      h('span', {}, ['连通域/过滤: ', h('b', { class: 'mono', text: `${d.timingMs.cc.toFixed(0)} ms` })]),
      h('span', {}, ['后端: ', h('b', { text: state.session.backendKind })]),
    );
  }

  async function runDetect(recomputeResidual: boolean): Promise<void> {
    if (!state.session.imaging || !state.session.trial) {
      toast('请先在成像页拍摄面板图像', 'warn');
      return;
    }
    const busy = h('span', { class: 'spin' });
    runBtn.prepend(busy);
    runBtn.disabled = true;
    try {
      if (recomputeResidual || !state.session.maps || mapsBg !== p.bgSigma) {
        await state.detectCurrent({ ...p });
        mapsBg = p.bgSigma;
      } else {
        const res = detectFromMaps(state.session.maps, state.session.trial, { ...p }, {}, state.backend.kind);
        state.session.detection = res;
        state.emit();
      }
      setKpi(); refreshOverlays(); refreshTable();
    } catch (e) {
      toast('检测失败: ' + (e instanceof Error ? e.message : String(e)), 'err');
      console.error(e);
    } finally {
      busy.remove();
      runBtn.disabled = false;
    }
  }

  const schedule = (recompute = false) => {
    window.clearTimeout(detTimer);
    detTimer = window.setTimeout(() => void runDetect(recompute), recompute ? 260 : 200);
  };

  function renderControls(): void {
    paramHost.innerHTML = '';
    const modeSel = selectField('阈值模式', p.thresholdMode, [
      { value: 'absolute', label: '绝对亮度差 (平场后 ΔI, 推荐)' },
      { value: 'relative', label: '相对对比度 ΔI/I (SEMU 口径)' },
    ], (v) => {
      p.thresholdMode = v as DetectParams['thresholdMode'];
      p.threshold = v === 'absolute' ? 0.003 : 0.01;
      state.persistSettings(); renderControls(); schedule(false);
    });

    const thSlider = p.thresholdMode === 'absolute'
      ? slider({ label: '阈值 T (归一化亮度差)', value: p.threshold, min: 0.001, max: 0.012, step: 0.0002,
          format: (v) => `${(v * 255).toFixed(1)} 级 / ${(v * 100).toFixed(2)}%`,
          onChange: (v) => { p.threshold = v; state.persistSettings(); schedule(false); } })
      : slider({ label: '阈值 T (相对对比度)', value: p.threshold, min: 0.002, max: 0.05, step: 0.001,
          format: (v) => `${(v * 100).toFixed(1)}%`,
          onChange: (v) => { p.threshold = v; state.persistSettings(); schedule(false); } });

    const polSel = selectField('极性过滤', p.polarity, [
      { value: 'both', label: '亮 + 暗' }, { value: 'bright', label: '仅亮 Mura' }, { value: 'dark', label: '仅暗 Mura' },
    ], (v) => { p.polarity = v as DetectParams['polarity']; state.persistSettings(); schedule(false); });

    const bgSlider = slider({ label: '背景估计尺度 bgSigma (px, 需大于最大缺陷)', value: p.bgSigma, min: 8, max: 240, step: 4,
      format: (v) => `${v} px`, onChange: (v) => { p.bgSigma = v; state.persistSettings(); schedule(true); } });

    const minArea = slider({ label: '最小连通域面积 (px)', value: p.minArea, min: 1, max: 200, step: 1,
      format: (v) => `${v}`, onChange: (v) => { p.minArea = v; state.persistSettings(); schedule(false); } });
    const maxArea = numberField('最大面积 px (0=不限)', p.maxArea, (v) => { p.maxArea = Math.max(0, v); state.persistSettings(); schedule(false); }, { min: 0 });
    const maxLen = numberField('最大外接边长 px (0=不限)', p.maxLength, (v) => { p.maxLength = Math.max(0, v); state.persistSettings(); schedule(false); }, { min: 0 });
    const morph = slider({ label: '形态学开运算半径 (去孤立噪点)', value: p.morphRadius, min: 0, max: 5, step: 1,
      format: (v) => `${v}`, onChange: (v) => { p.morphRadius = v; state.persistSettings(); schedule(false); } });
    const adapt = slider({ label: '噪声自适应系数 k (0=关闭; T=max(阈值, k·σ))', value: p.adaptiveK, min: 0, max: 8, step: 0.5,
      format: (v) => v === 0 ? '关闭' : `k=${v}`, onChange: (v) => { p.adaptiveK = v; state.persistSettings(); schedule(false); } });

    paramHost.append(modeSel, thSlider, polSel, bgSlider, minArea, h('div', { class: 'form-grid' }, [maxArea, maxLen]), morph, adapt);
  }
  renderControls();

  const runBtn = btn('▶ 运行检测', () => void runDetect(true), 'success');
  const recaptureBtn = btn('重新拍摄', () => { location.hash = '#/imaging'; }, 'ghost');

  const toggleRow = h('div', { class: 'viewer-legend' }, [
    makeToggle('真值框', toggles.truth, (v) => { toggles.truth = v; refreshOverlays(); }),
    makeToggle('检测框', toggles.det, (v) => { toggles.det = v; refreshOverlays(); }),
    makeToggle('检测掩膜', toggles.mask, (v) => { toggles.mask = v; refreshOverlays(); }),
    makeToggle('仅显示匹配框', toggles.onlyMatched, (v) => { toggles.onlyMatched = v; refreshOverlays(); }),
  ]);
  overlayHost.appendChild(toggleRow);

  const left = card('检测参数', [
    h('div', { class: 'note', text: '背景估计与差分在 WGSL compute 中执行(金字塔低通 + 多尺度残差); 阈值/极性/尺寸过滤在 TypeScript 中对回读残差执行, 调参即时生效。' }),
    paramHost,
    h('div', { class: 'btn-row' }, [runBtn, recaptureBtn]),
    h('div', { class: 'divider' }),
    timingHost,
  ]);

  const right = h('div', { class: 'col', style: { minWidth: 0 } }, [
    kpiHost,
    card('检测叠加结果', [
      overlayHost,
      viewer.root,
      h('div', { class: 'viewer-legend' }, [
        h('span', { class: 'legend-item' }, [h('span', { class: 'legend-swatch', style: { background: '#34d399' } }), '真值(绿虚线; 黄=漏检)']),
        h('span', { class: 'legend-item' }, [h('span', { class: 'legend-swatch', style: { background: '#22d3ee' } }), '检出匹配']),
        h('span', { class: 'legend-item' }, [h('span', { class: 'legend-swatch', style: { background: '#f87171' } }), '误检']),
      ]),
    ]),
    missedHost,
    tableHost,
  ]);

  page.appendChild(h('div', { class: 'grid grid-control-view' }, [left, right]));
  root.appendChild(page);

  // 初始化查看器与结果
  const im = state.session.imaging;
  if (im) {
    viewer.setImage(im.displayRGBA, im.width, im.height);
    mapsBg = p.bgSigma;
    if (state.session.detection) { setKpi(); refreshOverlays(); refreshTable(); }
    else { void runDetect(true); }
  } else {
    viewer.render();
    setKpi();
    viewer.root.appendChild(h('div', { style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'var(--muted)', pointerEvents: 'none' }, text: '尚无成像数据 —— 请先到成像页拍摄' }));
  }

  const unsub = state.subscribe(() => {
    const d = state.session.detection;
    if (d && state.session.trial) { setKpi(); refreshOverlays(); refreshTable(); }
  });
  return () => { unsub(); window.clearTimeout(detTimer); viewer.destroy(); };
}

function kpiCard(label: string, value: string, tone: string, foot: string): HTMLElement {
  return h('div', { class: 'kpi' }, [
    h('div', { class: 'kpi-label', text: label }),
    h('div', { class: `kpi-value ${tone === 'neutral' ? '' : tone}`, text: value }),
    h('div', { class: 'kpi-foot', text: foot }),
  ]);
}

function makeToggle(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const cb = h('input', { type: 'checkbox', class: 'checkbox', checked }) as HTMLInputElement;
  cb.addEventListener('change', () => onChange(cb.checked));
  return h('label', { class: 'legend-item', style: { cursor: 'pointer' } }, [cb, h('span', { text: label })]);
}
