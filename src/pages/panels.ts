/** 页面 1: 面板录入 —— 尺寸/分辨率/像素排列/亚像素结构, 持久化 IndexedDB */
import { h, btn, card, badge, toast, icon, slider, numberField, selectField } from '../ui/dom';
import { state } from '../state';
import { idb } from '../db';
import { subpixelWeights } from '../core/model';
import { defaultPanels } from '../core/defaults';
import type { PanelConfig, LayoutKind } from '../core/types';
import { uid } from '../core/rng';

function drawLayoutPreview(canvas: HTMLCanvasElement, p: PanelConfig): void {
  const W = canvas.clientWidth || 300;
  const H = 120;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = W * dpr; canvas.height = H * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);
  const img = ctx.createImageData(W, H);
  const viewW = p.layout === 'diamond' ? 16 : 22;
  const viewH = (viewW * H) / W;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = (x / W) * viewW;
      const py = (y / H) * viewH;
      const w = subpixelWeights(p, px, py);
      const o = (y * W + x) * 4;
      // 以中灰底 + 子像素开口发光
      img.data[o] = Math.min(255, 28 + 235 * w[0]);
      img.data[o + 1] = Math.min(255, 34 + 235 * w[1]);
      img.data[o + 2] = Math.min(255, 44 + 235 * w[2]);
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  ctx.fillStyle = 'rgba(226,232,240,0.85)';
  ctx.font = '11px system-ui';
  ctx.fillText(p.layout === 'diamond' ? '钻石(Pentile)晶格 · G 子像素占半' : 'RGB 条状 · 每像素 3 竖向子像素', 10, H - 10);
}

function panelCard(p: PanelConfig): HTMLElement {
  const pitchX = (p.widthMm / p.resW).toFixed(3);
  const preview = h('canvas', { class: 'panel-preview' }) as HTMLCanvasElement;
  requestAnimationFrame(() => drawLayoutPreview(preview, p));
  const selected = state.panelId === p.id;
  const cardEl = h('div', { class: `panel-card ${selected ? 'selected' : ''}` }, [
    h('div', { class: 'row', style: { justifyContent: 'space-between' } }, [
      h('strong', { style: { fontSize: '14px' }, text: p.name }),
      selected ? badge('当前面板', 'ok') : badge(p.builtin ? '内置' : '自定义', 'neutral'),
    ]),
    preview,
    h('div', { class: 'meta-row' }, [
      h('span', { class: 'meta-chip', text: `${p.resW}×${p.resH}` }),
      h('span', { class: 'meta-chip', text: `${p.widthMm}×${p.heightMm} mm` }),
      h('span', { class: 'meta-chip', text: `像素节距 ${pitchX} mm` }),
      h('span', { class: 'meta-chip', text: p.layout === 'diamond' ? '钻石排列' : 'RGB 条状' }),
      h('span', { class: 'meta-chip', text: `开口率 ${(p.fillFactor * 100).toFixed(0)}%` }),
      h('span', { class: 'meta-chip', text: `γ=${p.gamma} · ${p.maxBrightness} nit` }),
    ]),
    h('div', { class: 'card-actions' }, [
      btn(selected ? '✓ 使用中' : '选用', () => {
        state.panelId = p.id; state.persistSettings(); state.emit();
        toast(`已选用面板: ${p.name}`, 'ok');
        rerender();
      }, selected ? 'success' : 'primary', selected),
      btn('编辑', () => openEditor(p), 'ghost'),
      btn('删除', () => {
        if (p.builtin) { toast('内置面板不可删除, 可编辑参数', 'warn'); return; }
        if (confirm(`删除面板「${p.name}」? 关联缺陷集保留。`)) {
          void idb.delete('panels', p.id).then(async () => {
            state.panels = state.panels.filter((x) => x.id !== p.id);
            if (state.panelId === p.id) state.panelId = state.panels[0]?.id ?? '';
            state.persistSettings(); state.emit(); rerender();
            toast('已删除', 'ok');
          });
        }
      }, 'danger'),
    ]),
  ]);
  cardEl.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    state.panelId = p.id; state.persistSettings(); state.emit(); rerender();
  });
  return cardEl;
}

let rerender: () => void = () => {};

function openEditor(existing?: PanelConfig): void {
  const isNew = !existing;
  const p: PanelConfig = existing
    ? { ...existing }
    : {
        id: uid('panel'), name: '新面板', widthMm: 600, heightMm: 340,
        resW: 3840, resH: 2160, layout: 'rgb-stripe', fillFactor: 0.82,
        diamondPitch: 0.92, gamma: 2.2, maxBrightness: 300, createdAt: Date.now(),
      };

  const overlay = h('div', {
    style: { position: 'fixed', inset: 0, background: 'rgba(4,7,12,0.7)', zIndex: 80, display: 'grid', placeItems: 'center', padding: '20px' },
    onclick: (e: Event) => { if (e.target === overlay) overlay.remove(); },
  });
  const modal = h('div', { class: 'card', style: { width: 'min(720px, 100%)', maxHeight: '90vh', overflowY: 'auto' } });
  const preview = h('canvas', { class: 'panel-preview', style: { height: '140px' } }) as HTMLCanvasElement;
  requestAnimationFrame(() => drawLayoutPreview(preview, p));

  const nameF = h('input', { class: 'input', value: p.name }) as HTMLInputElement;
  const wMm = h('input', { class: 'input', type: 'number', value: p.widthMm, step: '0.1' }) as HTMLInputElement;
  const hMm = h('input', { class: 'input', type: 'number', value: p.heightMm, step: '0.1' }) as HTMLInputElement;
  const resW = h('input', { class: 'input', type: 'number', value: p.resW }) as HTMLInputElement;
  const resH = h('input', { class: 'input', type: 'number', value: p.resH }) as HTMLInputElement;
  const gamma = h('input', { class: 'input', type: 'number', value: p.gamma, step: '0.1' }) as HTMLInputElement;
  const bright = h('input', { class: 'input', type: 'number', value: p.maxBrightness }) as HTMLInputElement;
  const layoutSel = selectField<LayoutKind>('像素排列', p.layout, [
    { value: 'rgb-stripe', label: 'RGB 条状排列' },
    { value: 'diamond', label: '钻石(Pentile)排列' },
  ], (v) => { p.layout = v; requestAnimationFrame(() => drawLayoutPreview(preview, p)); });
  const ffSlider = slider({ label: '子像素开口率', value: p.fillFactor, min: 0.5, max: 0.98, step: 0.01, format: (v) => `${(v * 100).toFixed(0)}%`, onChange: (v) => { p.fillFactor = v; requestAnimationFrame(() => drawLayoutPreview(preview, p)); } });
  const dpSlider = slider({ label: '钻石晶格间距(节距倍数)', value: p.diamondPitch, min: 0.7, max: 1.2, step: 0.01, format: (v) => v.toFixed(2), onChange: (v) => { p.diamondPitch = v; requestAnimationFrame(() => drawLayoutPreview(preview, p)); } });

  const presetRow = h('div', { class: 'btn-row' }, [
    btn('4K 3840×2160', () => { resW.value = '3840'; resH.value = '2160'; p.resW = 3840; p.resH = 2160; }, 'ghost', true),
    btn('2K 2560×1440', () => { resW.value = '2560'; resH.value = '1440'; p.resW = 2560; p.resH = 1440; }, 'ghost', true),
    btn('FHD 1920×1080', () => { resW.value = '1920'; resH.value = '1080'; p.resW = 1920; p.resH = 1080; }, 'ghost', true),
    btn('手机 1080×2340', () => { resW.value = '1080'; resH.value = '2340'; p.resW = 1080; p.resH = 2340; p.layout = 'diamond'; }, 'ghost', true),
  ]);

  modal.appendChild(h('div', { class: 'card-head' }, [h('h3', { text: isNew ? '新建面板' : `编辑面板 · ${p.name}` }), h('div', { class: 'spacer' }), btn('✕', () => overlay.remove(), 'ghost')]));
  const body = h('div', { class: 'card-body' }, [
    h('div', { class: 'field' }, [h('span', { class: 'field-label', text: '面板名称' }), nameF]),
    preview,
    h('div', { class: 'form-grid' }, [
      h('label', { class: 'field' }, [h('span', { class: 'field-label', text: '有效区宽 mm' }), wMm]),
      h('label', { class: 'field' }, [h('span', { class: 'field-label', text: '有效区高 mm' }), hMm]),
      h('label', { class: 'field' }, [h('span', { class: 'field-label', text: '水平分辨率 px' }), resW]),
      h('label', { class: 'field' }, [h('span', { class: 'field-label', text: '垂直分辨率 px' }), resH]),
      h('label', { class: 'field' }, [h('span', { class: 'field-label', text: '电光 gamma' }), gamma]),
      h('label', { class: 'field' }, [h('span', { class: 'field-label', text: '白场亮度 cd/m²' }), bright]),
    ]),
    presetRow,
    layoutSel,
    ffSlider,
    dpSlider,
    h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '6px' } }, [
      btn('取消', () => overlay.remove(), 'ghost'),
      btn('保存面板', async () => {
        p.name = nameF.value.trim() || '未命名面板';
        p.widthMm = Number(wMm.value); p.heightMm = Number(hMm.value);
        p.resW = Number(resW.value); p.resH = Number(resH.value);
        p.gamma = Number(gamma.value); p.maxBrightness = Number(bright.value);
        if (!p.resW || !p.resH || p.widthMm <= 0 || p.heightMm <= 0) { toast('尺寸/分辨率无效', 'err'); return; }
        await idb.put('panels', p);
        const all = await idb.getAll<PanelConfig>('panels');
        state.panels = all;
        state.panelId = p.id;
        state.persistSettings(); state.emit();
        overlay.remove(); rerender();
        toast(`面板「${p.name}」已保存到 IndexedDB`, 'ok');
      }, 'primary'),
    ]),
  ]);
  modal.appendChild(body);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
}

export function renderPanelsPage(root: HTMLElement): void {
  const page = h('div', { class: 'page' });
  const head = h('div', { class: 'row', style: { justifyContent: 'space-between' } }, [
    h('div', {}, [
      h('h2', { style: { fontSize: '19px' }, text: '面板录入' }),
      h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' }, text: '录入面板尺寸、分辨率与亚像素结构; 支持 RGB 条状与钻石(Pentile)排列。数据持久化在浏览器 IndexedDB。' }),
    ]),
    h('div', { class: 'btn-row' }, [
      btn('恢复内置面板', async () => {
        await idb.bulkPut('panels', defaultPanels());
        state.panels = await idb.getAll<PanelConfig>('panels');
        state.emit(); rerender(); toast('已恢复 3 块内置测试面板', 'ok');
      }, 'ghost'),
      btn('+ 新建面板', () => openEditor(), 'primary'),
    ]),
  ]);

  const grid = h('div', { class: 'item-grid' });
  rerender = () => {
    grid.innerHTML = '';
    for (const p of state.panels) grid.appendChild(panelCard(p));
  };
  rerender();

  const info = card('说明', [
    h('div', { class: 'note' }, [
      '· 像素排列决定亚像素采样与摩尔纹仿真: RGB 条状每像素含 R/G/B 三个竖向子像素; 钻石排列采用 45° 旋转晶格, 绿色子像素数量占半, 与 Pentile 一致。',
      h('br'),
      '· 面板物理尺寸用于 SEMU 人眼可见度的角尺寸换算; 分辨率与相机分辨率的比值决定成像缩放与混叠。',
      h('br'),
      '· 内置 4K 条状面板(3840×2160)为验收主面板, 统计页的 4K 耗时指标基于它。',
    ]),
  ]);

  page.append(head, grid, info);
  root.appendChild(page);
}
