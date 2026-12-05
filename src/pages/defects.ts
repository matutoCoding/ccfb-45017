/** 页面 2: 缺陷库 —— 点/线/块 × 亮/暗模板, 大小/对比度可调, 程序生成带真值缺陷集 */
import { h, btn, card, badge, toast, icon, slider, selectField, numberField, checkboxField } from '../ui/dom';
import { state } from '../state';
import { idb } from '../db';
import { generateDefectSet, generateDefects } from '../core/generator';
import { defectShape } from '../core/model';
import type { DefectTemplate, DefectSpec, DefectSet } from '../core/types';

function defectThumb(d: DefectSpec): HTMLCanvasElement {
  const c = h('canvas', { class: 'defect-thumb' }) as HTMLCanvasElement;
  const W = 180, H = 110;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = W * dpr; c.height = H * dpr;
  const ctx = c.getContext('2d')!;
  ctx.scale(dpr, dpr);
  const half = Math.max(d.sizeX, d.sizeY) * 1.8 + 10;
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = d.cx + ((x / W) * 2 - 1) * half * (W / H) * 0.9;
      const py = d.cy + ((y / H) * 2 - 1) * half;
      const s = defectShape(d, px, py);
      const o = (y * W + x) * 4;
      if (d.polarity === 'bright') {
        img.data[o] = 18 + 237 * s; img.data[o + 1] = 16 + 190 * s; img.data[o + 2] = 12 + 110 * s;
      } else {
        img.data[o] = 10 + 90 * s; img.data[o + 1] = 14 + 150 * s; img.data[o + 2] = 22 + 233 * s;
      }
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  ctx.strokeStyle = 'rgba(226,232,240,0.5)';
  ctx.beginPath(); ctx.moveTo(W / 2 - 5, H / 2); ctx.lineTo(W / 2 + 5, H / 2); ctx.moveTo(W / 2, H / 2 - 5); ctx.lineTo(W / 2, H / 2 + 5); ctx.stroke();
  return c;
}

const typeLabel = { point: '点 Mura', line: '线 Mura', block: '块 Mura' } as const;

function templateEditor(t: DefectTemplate, onSaved: () => void): void {
  const overlay = h('div', { style: { position: 'fixed', inset: 0, background: 'rgba(4,7,12,0.7)', zIndex: 80, display: 'grid', placeItems: 'center', padding: '20px' }, onclick: (e: Event) => { if (e.target === overlay) overlay.remove(); } });
  const modal = h('div', { class: 'card', style: { width: 'min(560px,100%)', maxHeight: '90vh', overflowY: 'auto' } });
  const sx0 = numberField('尺寸 X 下限(px)', t.sizeXRange[0], (v) => (t.sizeXRange[0] = v), { min: 0 });
  const sx1 = numberField('尺寸 X 上限(px)', t.sizeXRange[1], (v) => (t.sizeXRange[1] = v), { min: 0 });
  const sy0 = numberField('尺寸 Y 下限(px)', t.sizeYRange[0], (v) => (t.sizeYRange[0] = v), { min: 0 });
  const sy1 = numberField('尺寸 Y 上限(px)', t.sizeYRange[1], (v) => (t.sizeYRange[1] = v), { min: 0 });
  const c0 = numberField('对比度下限', t.contrastRange[0], (v) => (t.contrastRange[0] = v), { step: 0.005 });
  const c1 = numberField('对比度上限', t.contrastRange[1], (v) => (t.contrastRange[1] = v), { step: 0.005 });
  const cnt = numberField('每组生成数量', t.count, (v) => (t.count = Math.max(0, Math.round(v))), { min: 0 });
  const en = checkboxField('启用该模板', t.enabled, (v) => (t.enabled = v));
  modal.appendChild(h('div', { class: 'card-head' }, [h('h3', { text: `编辑模板 · ${t.name}` }), h('div', { class: 'spacer' }), btn('✕', () => overlay.remove(), 'ghost')]));
  modal.appendChild(h('div', { class: 'card-body' }, [
    h('div', { class: 'form-grid' }, [sx0, sx1, sy0, sy1, c0, c1, cnt, en]),
    h('div', { class: 'note', text: '对比度为参考灰阶 128 处的相对亮度偏差 ΔL/L; 尺寸单位为面板逻辑像素。' }),
    h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, [
      btn('取消', () => overlay.remove(), 'ghost'),
      btn('保存模板', async () => {
        await idb.put('templates', t);
        state.templates = await idb.getAll<DefectTemplate>('templates');
        overlay.remove(); onSaved(); toast('模板已保存', 'ok');
      }, 'primary'),
    ]),
  ]));
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
}

let selectedDefectId: string | null = null;
let rerenderGallery: () => void = () => {};

function defectDetail(set: DefectSet, d: DefectSpec, refresh: () => void): HTMLElement {
  const save = async () => {
    await idb.put('sets', set);
    state.sets = await idb.getAll<DefectSet>('sets');
    state.emit(); refresh();
    toast('缺陷参数已更新并写入 IndexedDB', 'ok');
  };
  return card(`缺陷真值详情 · ${d.id.slice(-6)}`, [
    h('div', { class: 'row' }, [
      badge(typeLabel[d.type], 'info'),
      badge(d.polarity === 'bright' ? '亮缺陷' : '暗缺陷', d.polarity === 'bright' ? 'warn' : 'bad'),
      h('span', { class: 'mono muted', text: `中心 (${d.cx.toFixed(1)}, ${d.cy.toFixed(1)}) · 角度 ${d.angleDeg.toFixed(0)}° · seed ${d.seed}` }),
    ]),
    slider({ label: '对比度 (参考灰阶 128)', value: d.contrast, min: 0.005, max: 0.3, step: 0.001, format: (v) => `${(v * 100).toFixed(1)}%`, onChange: (v) => { d.contrast = v; void save(); } }),
    slider({ label: '特征尺寸 X (面板 px)', value: d.sizeX, min: 1, max: 400, step: 0.5, format: (v) => v.toFixed(1), onChange: (v) => { d.sizeX = v; void save(); } }),
    slider({ label: '特征尺寸 Y (面板 px)', value: d.sizeY, min: 0.5, max: 300, step: 0.5, format: (v) => v.toFixed(1), onChange: (v) => { d.sizeY = v; void save(); } }),
    slider({ label: '边缘柔和度', value: d.softness, min: 0.05, max: 0.95, step: 0.01, format: (v) => v.toFixed(2), onChange: (v) => { d.softness = v; void save(); } }),
    h('div', { class: 'note', text: '该缺陷带已知真值几何参数, 统计页据此计算漏检/误检; 修改后成像与检测会使用新参数。' }),
  ]);
}

export function renderDefectsPage(root: HTMLElement): void {
  const page = h('div', { class: 'page' });

  const panelSel = selectField('生成到面板', state.panelId, state.panels.map((p) => ({ value: p.id, label: p.name })), (v) => { state.panelId = v; state.persistSettings(); });
  const seedInput = h('input', { class: 'input mono', type: 'number', value: 45017 }) as HTMLInputElement;
  const countInput = h('input', { class: 'input', type: 'number', value: 0, min: 0 }) as HTMLInputElement;

  const tplList = h('div', { class: 'col', style: { gap: '8px' } });
  const renderTemplates = () => {
    tplList.innerHTML = '';
    for (const t of state.templates) {
      const row = h('div', { class: 'panel-card', style: { padding: '10px 12px', gap: '6px', cursor: 'default' } }, [
        h('div', { class: 'row', style: { justifyContent: 'space-between' } }, [
          h('strong', { style: { fontSize: '13px' }, text: t.name }),
          checkboxField('', t.enabled, (v) => { t.enabled = v; void idb.put('templates', t).then(() => { state.templates = state.templates.map((x) => x.id === t.id ? t : x); }); }),
        ]),
        h('div', { class: 'meta-row' }, [
          h('span', { class: 'meta-chip', text: `X ${t.sizeXRange[0]}~${t.sizeXRange[1]}` }),
          h('span', { class: 'meta-chip', text: `Y ${t.sizeYRange[0]}~${t.sizeYRange[1]}` }),
          h('span', { class: 'meta-chip', text: `对比 ${(t.contrastRange[0] * 100).toFixed(1)}~${(t.contrastRange[1] * 100).toFixed(1)}%` }),
          h('span', { class: 'meta-chip', text: `×${t.count}` }),
        ]),
        btn('编辑范围/数量', () => templateEditor(t, renderTemplates), 'btn-sm ghost'),
      ]);
      tplList.appendChild(row);
    }
  };
  renderTemplates();

  const setList = h('div', { class: 'col', style: { gap: '6px' } });
  const renderSetList = () => {
    setList.innerHTML = '';
    for (const s of state.sets) {
      const active = state.setId === s.id;
      setList.appendChild(h('div', {
        class: `meta-chip ${active ? '' : ''}`,
        style: { cursor: 'pointer', padding: '8px 10px', borderRadius: '8px', border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`, background: active ? 'var(--accent-dim)' : 'var(--bg-soft)', color: active ? 'var(--accent)' : 'var(--muted)' },
        onclick: () => { state.setId = s.id; state.persistSettings(); state.emit(); rerenderGallery(); renderSetList(); toast(`已载入缺陷集: ${s.name}`, 'ok'); },
      }, `${s.name} · ${s.defects.length} 缺陷`));
    }
  };
  renderSetList();

  const left = h('div', { class: 'col' }, [
    card('缺陷库模板', [
      h('div', { class: 'note', text: '六类模板覆盖点/线/块 Mura 与亮/暗极性; 调整范围后用于批量生成。' }),
      tplList,
    ]),
    card('生成带真值缺陷集', [
      panelSel,
      h('label', { class: 'field' }, [h('span', { class: 'field-label', text: '随机种子(可复现)' }), seedInput]),
      h('label', { class: 'field' }, [h('span', { class: 'field-label', text: '缺陷总数(0=按模板数量)' }), countInput]),
      btn('⚙ 程序生成缺陷集', () => {
        const panel = state.panels.find((p) => p.id === (panelSel.querySelector('select') as HTMLSelectElement).value) ?? state.currentPanel();
        const seed = Number(seedInput.value) || 1;
        const total = Number(countInput.value) || 0;
        const set = generateDefectSet(panel, state.templates, seed, `生成集 · ${panel.name.split(' ·')[0]} · seed${seed}`);
        if (total > 0) set.defects = generateDefects(panel, state.templates, seed, { total });
        void idb.put('sets', set).then(async () => {
          state.sets = await idb.getAll<DefectSet>('sets');
          state.setId = set.id; state.panelId = panel.id;
          state.persistSettings(); state.emit(); renderSetList(); rerenderGallery();
          toast(`已生成 ${set.defects.length} 个带真值缺陷并保存`, 'ok');
        });
      }, 'primary'),
      h('div', { class: 'divider' }),
      h('div', { class: 'field-label', text: '已保存缺陷集(点击载入)' }),
      setList,
    ]),
  ]);

  const galleryWrap = h('div', { class: 'col' });
  const detailHost = h('div');

  rerenderGallery = () => {
    galleryWrap.innerHTML = '';
    detailHost.innerHTML = '';
    const set = state.currentSet();
    if (!set) { galleryWrap.appendChild(h('div', { class: 'note', text: '暂无缺陷集, 请在左侧生成。' })); return; }
    const head = h('div', { class: 'row', style: { justifyContent: 'space-between' } }, [
      h('div', {}, [
        h('h3', { style: { fontSize: '15px' }, text: set.name }),
        h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '3px' }, text: `面板 ${set.panelId} · 种子 ${set.seed} · ${set.defects.length} 个真值缺陷` }),
      ]),
      h('div', { class: 'btn-row' }, [
        badge('已知真值', 'ok'),
        btn('导出真值 JSON', () => {
          const blob = new Blob([JSON.stringify({ set: set.name, seed: set.seed, defects: set.defects }, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a'); a.href = url; a.download = `${set.id}-truth.json`; a.click();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
          toast('真值 JSON 已导出', 'ok');
        }, 'ghost', false),
        btn('去成像页拍摄 →', () => { location.hash = '#/imaging'; }, 'primary'),
      ]),
    ]);
    const grid = h('div', { class: 'item-grid' });
    set.defects.forEach((d, i) => {
      const c = defectThumb(d);
      const item = h('div', { class: `defect-card ${selectedDefectId === d.id ? 'selected' : ''}`, style: { padding: '10px' } }, [
        c,
        h('div', { class: 'row', style: { justifyContent: 'space-between' } }, [
          h('strong', { style: { fontSize: '12.5px' }, text: `#${i + 1} ${typeLabel[d.type]}` }),
          badge(d.polarity === 'bright' ? '亮' : '暗', d.polarity === 'bright' ? 'warn' : 'bad'),
        ]),
        h('div', { class: 'meta-row' }, [
          h('span', { class: 'meta-chip', text: `${d.sizeX.toFixed(0)}×${d.sizeY.toFixed(0)}px` }),
          h('span', { class: 'meta-chip', text: `C ${(d.contrast * 100).toFixed(1)}%` }),
        ]),
      ]);
      item.addEventListener('click', () => {
        selectedDefectId = d.id;
        rerenderGallery();
        detailHost.innerHTML = '';
        detailHost.appendChild(defectDetail(set, d, () => rerenderGallery()));
        detailHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      grid.appendChild(item);
    });
    galleryWrap.append(head, grid, detailHost);
    if (selectedDefectId) {
      const d = set.defects.find((x) => x.id === selectedDefectId);
      if (d) detailHost.appendChild(defectDetail(set, d, () => rerenderGallery()));
    }
  };
  rerenderGallery();

  const right = h('div', { class: 'col', style: { minWidth: 0 } }, [galleryWrap]);
  const layout = h('div', { class: 'grid grid-sidebar' }, [left, right]);
  page.appendChild(layout);
  root.appendChild(page);
}
