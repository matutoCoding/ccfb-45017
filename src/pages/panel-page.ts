// 页面 1：面板录入 —— 尺寸/分辨率/像素排列/亚像素结构，IndexedDB 持久化 + 实时预览
import type { AppContext } from '../app/context';
import type { PanelSpec, PixelArrangement } from '../core/types';
import { COLOR_PRESETS } from '../core/types';
import { renderSubpixelPreview } from '../core/model';
import { h, button, sliderRow, selectRow, toast, modal } from '../ui/dom';
import * as db from '../data/db';
import { newId } from '../app/context';

function blankPanel(): PanelSpec {
  return {
    id: newId('panel'), name: '新面板', widthMm: 300, heightMm: 170,
    resX: 1920, resY: 1080, arrangement: 'rgb-stripe',
    subPitchXFrac: 1 / 3, subPitchYFrac: 1, fill: 0.86, diamondPhase: 0,
    gamma: 2.2, peakLum: 300, nativeUneven: 2, builtin: false, createdAt: Date.now(),
  };
}

export function mountPanelPage(ctx: AppContext, root: HTMLElement): void {
  let form: PanelSpec = { ...ctx.currentPanel() };
  let previewTimer: ReturnType<typeof setTimeout> | null = null;

  const previewCanvas = h('canvas', { class: 'mini-canvas', width: '760', height: '210' }) as HTMLCanvasElement;

  function drawPreview(): void {
    const c = previewCanvas.getContext('2d');
    if (!c) return;
    try {
      renderSubpixelPreview(c, form, 128, COLOR_PRESETS[0], 760, 210, 16, 7);
    } catch (e) { console.warn(e); }
  }
  function schedulePreview(): void {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(drawPreview, 120);
  }

  // ---- 派生信息 ----
  const infoEl = h('div', { class: 'kv' });
  function refreshInfo(): void {
    const pitchX = form.widthMm / form.resX;
    const pitchY = form.heightMm / form.resY;
    const ppi = Math.round(form.resX / (form.widthMm / 25.4));
    const subPitch = pitchX * form.subPitchXFrac;
    infoEl.replaceChildren(
      h('dt', {}, '逻辑像素节距'), h('dd', {}, `${pitchX.toFixed(3)} × ${pitchY.toFixed(3)} mm`),
      h('dt', {}, 'PPI（横向）'), h('dd', {}, String(ppi)),
      h('dt', {}, '子像素节距'), h('dd', {}, `${subPitch.toFixed(3)} mm`),
      h('dt', {}, '排列方式'), h('dd', {}, form.arrangement === 'diamond' ? '钻石（Pentile 风格）' : 'RGB 条状'),
      h('dt', {}, '子像素密度'), h('dd', {}, form.arrangement === 'diamond' ? '错位菱形晶格 G-R-G-B' : '每逻辑像素 3 竖条'),
    );
  }

  // ---- 表单控件 ----
  const nameInput = h('input', { type: 'text', value: form.name }) as HTMLInputElement;
  nameInput.addEventListener('input', () => { form.name = nameInput.value; });

  const numInputs: { key: keyof PanelSpec; input: HTMLInputElement; unit?: string }[] = [];
  const num = (label: string, key: keyof PanelSpec, min: number, max: number, step: number, unit?: string) => {
    const input = h('input', {
      type: 'number', value: String(form[key] as number), min: String(min), max: String(max),
      step: String(step), class: 'num-input',
    }) as HTMLInputElement;
    input.addEventListener('change', () => {
      (form[key] as number) = parseFloat(input.value) || 0;
      refreshInfo(); schedulePreview();
    });
    numInputs.push({ key, input, unit });
    return h('div', { class: 'ctrl-row inline' }, h('label', {}, label), input, unit ? h('span', { class: 'unit' }, unit) : null);
  };
  function syncNumbers(): void {
    for (const n of numInputs) n.input.value = String(form[n.key] as number);
  }

  const arrangementSel = selectRow<PixelArrangement>({
    label: '像素排列', value: form.arrangement,
    options: [
      { value: 'rgb-stripe', label: 'RGB 条状排列（Stripe）' },
      { value: 'diamond', label: '钻石排列（Diamond / Pentile）' },
    ],
    onChange: (v) => {
      form.arrangement = v;
      if (v === 'rgb-stripe') { form.subPitchXFrac = 1 / 3; form.subPitchYFrac = 1; form.fill = 0.86; form.diamondPhase = 0; }
      else { form.subPitchXFrac = 0.5; form.subPitchYFrac = 0.5; form.fill = 0.8; form.diamondPhase = 0; }
      rebuildControls(); refreshInfo(); drawPreview(); renderList();
    },
  });

  const sliders: Record<string, ReturnType<typeof sliderRow>> = {};
  function makeSlider(label: string, key: keyof PanelSpec, min: number, max: number, step: number, fmt?: (v: number) => string, hint?: string) {
    const s = sliderRow({
      label, value: form[key] as number, min, max, step, hint,
      format: fmt,
      onChange: (v) => { (form[key] as number) = v; refreshInfo(); schedulePreview(); },
    });
    sliders[key] = s;
    return s.row;
  }

  const subControls = h('div', { id: 'sub-controls' });
  function rebuildControls(): void {
    subControls.replaceChildren(
      makeSlider('子像素水平节距系数', 'subPitchXFrac', 0.2, 1, 0.01, (v) => v.toFixed(2), '占逻辑像素节距比例：RGB 条≈0.33，钻石≈0.5'),
      makeSlider('子像素垂直节距系数', 'subPitchYFrac', 0.2, 1, 0.01, (v) => v.toFixed(2)),
      makeSlider('发光填充率', 'fill', 0.4, 1, 0.01, (v) => `${(v * 100).toFixed(0)}%`, '子像素发光面积占比（其余为黑矩阵）'),
      ...(form.arrangement === 'diamond'
        ? [makeSlider('钻石晶格相位', 'diamondPhase', -0.5, 0.5, 0.01, (v) => v.toFixed(2), '错位相位（逻辑像素单位）')]
        : []),
      makeSlider('Gamma', 'gamma', 1.6, 2.8, 0.05, (v) => v.toFixed(2), 'OLED 驱动码→发光近似指数'),
      makeSlider('峰值亮度', 'peakLum', 80, 1000, 10, (v) => `${v.toFixed(0)} cd/m²`),
      makeSlider('固有不均强度', 'nativeUneven', 0, 6, 0.1, (v) => `Δcode ${v.toFixed(1)}`, '面板自带低频亮度不均（非真值背景）'),
    );
  }

  const editorCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '面板参数录入'), h('span', { class: 'tag' }, 'Panel Spec')),
    h('div', { class: 'card-body' },
      h('div', { class: 'ctrl-row' }, h('div', { class: 'ctrl-head' }, h('label', {}, '面板名称')), nameInput),
      h('div', { class: 'grid grid-2' },
        num('显示区宽度', 'widthMm', 20, 2000, 0.1, 'mm'),
        num('显示区高度', 'heightMm', 20, 2000, 0.1, 'mm'),
        num('逻辑分辨率宽', 'resX', 320, 8192, 1),
        num('逻辑分辨率高', 'resY', 320, 8192, 1),
      ),
      arrangementSel,
      h('hr', { class: 'hr' }),
      subControls,
      h('div', { class: 'btn-row', style: 'margin-top:6px' },
        button('💾 保存面板', () => { void savePanel(); }, 'primary'),
        button('＋ 新建空白面板', () => { form = blankPanel(); syncForm(); rebuildControls(); refreshInfo(); drawPreview(); renderList(); toast('已新建空白面板，填写后保存'); }),
        button('恢复内置基准', () => { form = { ...ctx.state.panels.find((p) => p.builtin && p.arrangement === 'rgb-stripe')! }; syncForm(); rebuildControls(); refreshInfo(); drawPreview(); renderList(); }),
      ),
    ),
  );

  // ---- 面板列表 ----
  const listEl = h('div', { class: 'choice-list' });
  function renderList(): void {
    listEl.replaceChildren();
    for (const p of ctx.state.panels) {
      const selected = p.id === form.id;
      const item = h('div', { class: `choice-item ${selected ? 'selected' : ''}` },
        h('div', { class: 'ci-main' },
          h('div', { class: 'ci-title' }, p.name,
            p.builtin ? h('span', { class: 'run-pill' }, '内置') : h('span', { class: 'run-pill' }, '自定义'),
            h('span', { class: `pill ${p.arrangement === 'diamond' ? 'pill-dark' : 'pill-bright'}` }, p.arrangement === 'diamond' ? '钻石' : 'RGB 条')),
          h('div', { class: 'ci-sub' }, `${p.widthMm}×${p.heightMm}mm · ${p.resX}×${p.resY} · γ${p.gamma}`),
        ),
        h('div', { class: 'ci-actions' },
          button('编辑', () => { form = { ...p }; syncForm(); rebuildControls(); refreshInfo(); drawPreview(); renderList(); }, 'sm'),
          p.builtin ? null : button('删除', () => {
            modal('删除面板', `确定删除自定义面板「${p.name}」？相关运行记录保留。`, [
              { label: '删除', kind: 'danger', onClick: () => {
                void db.deletePanel(p.id).then(async () => { await ctx.reloadPanels(); if (ctx.state.panelId === p.id) ctx.state.panelId = ctx.state.panels[0]?.id ?? ''; renderList(); toast('面板已删除', 'ok'); });
              } },
            ]);
          }, 'sm btn-danger'),
        ),
      );
      item.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.btn')) return;
        form = { ...p }; syncForm(); rebuildControls(); refreshInfo(); drawPreview(); renderList();
      });
      listEl.append(item);
    }
  }

  function syncForm(): void {
    nameInput.value = form.name;
    syncNumbers();
    // 数字输入框直接重建较简单：触发 rebuild 不覆盖 numberRow；这里仅同步名称与排列
    const sel = editorCard.querySelector('select.select') as HTMLSelectElement | null;
    if (sel) sel.value = form.arrangement;
  }

  async function savePanel(): Promise<void> {
    if (!form.name.trim()) { toast('请填写面板名称', 'err'); return; }
    if (form.resX > 8192 || form.resY > 8192) { toast('分辨率超出纹理上限 8192', 'err'); return; }
    await db.savePanel(form);
    await ctx.reloadPanels();
    ctx.state.panelId = form.id;
    ctx.state.testSet = null; // 面板变化后测试集需重建
    renderList();
    toast(`面板「${form.name}」已存入 IndexedDB`, 'ok');
  }

  const previewCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '亚像素结构实时预览'), h('span', { class: 'tag' }, '16×7 逻辑像素放大')),
    h('div', { class: 'card-body' },
      h('div', { class: 'viewer-wrap' }, previewCanvas, h('div', { class: 'canvas-note' }, '灰阶 128 · 标准 D65 · 与 WGSL 亚像素模型同式')),
      h('div', { class: 'viewer-legend', style: 'margin-top:10px' },
        h('span', {}, h('span', { class: 'legend-dot', style: 'background:#ef4444' }), 'R'),
        h('span', {}, h('span', { class: 'legend-dot', style: 'background:#22c55e' }), 'G'),
        h('span', {}, h('span', { class: 'legend-dot', style: 'background:#3b82f6' }), 'B'),
        h('span', { class: 'muted' }, '黑色为黑矩阵/间隙'),
      ),
    ),
  );

  const infoCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '几何参数')),
    h('div', { class: 'card-body' }, infoEl),
  );

  root.append(
    h('div', { class: 'grid grid-main-side' },
      h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, editorCard, previewCard),
      h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' },
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, '已录入面板'), h('span', { class: 'spacer' }), h('span', { class: 'run-pill', id: 'panel-count' }, String(ctx.state.panels.length))), h('div', { class: 'card-body' }, listEl)),
        infoCard,
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, '说明')),
          h('div', { class: 'card-body two-col-text' },
            '面板参数是成像仿真的几何与光学基准：物理尺寸与分辨率决定像素节距；像素排列与亚像素结构决定相机采样时的摩尔纹与彩色混叠。',
            '钻石排列按错位菱形晶格、G-R-G-B 颜色槽建模；RGB 条状按每逻辑像素 3 个竖直子像素建模。',
            '所有面板通过 IndexedDB 持久化，产线可录入多批次面板并在成像页切换。')),
      ),
    ),
  );

  rebuildControls();
  refreshInfo();
  renderList();
  drawPreview();
}
