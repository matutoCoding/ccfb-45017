// 页面 2：缺陷库 —— 点/线/块 Mura 模板编辑（亮暗/大小/对比度）+ 带真值测试集生成与分布图
import type { AppContext } from '../app/context';
import { newId } from '../app/context';
import type { DefectKind, DefectTemplate, Polarity, ProfileShape } from '../core/types';
import { COLOR_PRESETS } from '../core/types';
import { h, button, sliderRow, selectRow, toast, modal } from '../ui/dom';
import * as db from '../data/db';
import { generateTestSet } from '../core/generate';

function blankTemplate(): DefectTemplate {
  return {
    id: newId('tpl'), name: '新缺陷模板', kind: 'point', polarity: 'dark',
    contrastCode: 8, sizeWMm: 2, sizeHMm: 2, angleDeg: 0, shape: 'gaussian', count: 8,
    builtin: false, createdAt: Date.now(),
  };
}

/** 在画布上绘制面板 + 真值缺陷分布（mm 坐标映射） */
function drawTruthMap(canvas: HTMLCanvasElement, ctx: AppContext): void {
  const set = ctx.state.testSet;
  const panel = ctx.currentPanel();
  const W = canvas.width, H = canvas.height;
  const c = canvas.getContext('2d')!;
  c.clearRect(0, 0, W, H);
  c.fillStyle = '#070b13'; c.fillRect(0, 0, W, H);
  const pad = 26;
  const scale = Math.min((W - pad * 2) / panel.widthMm, (H - pad * 2) / panel.heightMm);
  const pw = panel.widthMm * scale, ph = panel.heightMm * scale;
  const ox = (W - pw) / 2, oy = (H - ph) / 2;
  // 面板
  c.fillStyle = '#111a2b'; c.strokeStyle = '#334155'; c.lineWidth = 1.5;
  c.beginPath(); c.roundRect(ox, oy, pw, ph, 6); c.fill(); c.stroke();
  if (!set) return;
  const mx = (mmx: number) => ox + (mmx + panel.widthMm / 2) * scale;
  const my = (mmy: number) => oy + (mmy + panel.heightMm / 2) * scale;
  for (const d of set.defects) {
    const color = d.polarity === 'bright' ? '#fbbf24' : '#38bdf8';
    c.fillStyle = color + 'cc'; c.strokeStyle = color; c.lineWidth = 1;
    const cx = mx(d.cxMm), cy = my(d.cyMm);
    if (d.kind === 'point') {
      const r = Math.max(2.5, (d.wMm / 2) * scale);
      c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.fill(); c.stroke();
    } else {
      c.save(); c.translate(cx, cy); c.rotate((d.angleDeg * Math.PI) / 180);
      const rw = Math.max(3, d.wMm * scale), rh = Math.max(1.6, d.hMm * scale);
      c.beginPath(); c.roundRect(-rw / 2, -rh / 2, rw, rh, d.kind === 'line' ? rh / 2 : 3);
      c.fill(); c.stroke(); c.restore();
    }
  }
  c.fillStyle = '#64748b'; c.font = '11px Consolas, monospace'; c.textAlign = 'left';
  c.fillText(`${set.defects.length} 个真值缺陷 · 种子 ${set.seed} · 灰阶 ${set.grayCode}`, 10, H - 8);
}

export function mountLibraryPage(ctx: AppContext, root: HTMLElement): void {
  let editing: DefectTemplate = { ...(ctx.state.templates[0] ?? blankTemplate()) };
  const mapCanvas = h('canvas', { class: 'mini-canvas', width: '720', height: '300' }) as HTMLCanvasElement;

  // ---------- 模板表格 ----------
  const tableWrap = h('div', { class: 'table-wrap' });
  function renderTable(): void {
    const rows = ctx.state.templates.map((t) => {
      const sizeText = t.kind === 'point' ? `Ø${t.sizeWMm.toFixed(1)}mm`
        : t.kind === 'line' ? `${t.sizeWMm.toFixed(0)}×${t.sizeHMm.toFixed(1)}mm @${t.angleDeg}°`
        : `${t.sizeWMm.toFixed(0)}×${t.sizeHMm.toFixed(0)}mm`;
      const tr = h('tr', { style: 'cursor:pointer' },
        h('td', {}, h('div', { style: 'display:flex;gap:8px;align-items:center' },
          h('span', { class: `pill ${t.kind === 'point' ? 'pill-dark' : t.kind === 'line' ? 'pill-warn' : 'pill-bright'}` },
            t.kind === 'point' ? '点' : t.kind === 'line' ? '线' : '块'),
          h('span', {}, t.name))),
        h('td', {}, h('span', { class: `pill ${t.polarity === 'bright' ? 'pill-bright' : 'pill-dark'}` }, t.polarity === 'bright' ? '亮' : '暗')),
        h('td', { class: 'num' }, `Δ${t.contrastCode}`),
        h('td', { class: 'mono' }, sizeText),
        h('td', { class: 'num' }, String(t.count)),
        h('td', {}, h('div', { class: 'btn-row', style: 'gap:4px' },
          button('编辑', () => { editing = { ...t }; buildEditor(); }, 'sm'),
          t.builtin ? null : button('删', () => {
            modal('删除模板', `删除缺陷模板「${t.name}」？`, [{ label: '删除', kind: 'danger', onClick: () => {
              void db.deleteTemplate(t.id).then(async () => { await ctx.reloadTemplates(); renderTable(); toast('模板已删除', 'ok'); });
            } }]);
          }, 'sm btn-danger'),
        )),
      );
      tr.addEventListener('click', (e) => { if (!(e.target as HTMLElement).closest('.btn')) { editing = { ...t }; buildEditor(); } });
      return tr;
    });
    tableWrap.replaceChildren(
      h('table', { class: 'data' },
        h('thead', {}, h('tr', {},
          h('th', {}, '模板'), h('th', {}, '极性'), h('th', { class: 'num' }, '对比度'),
          h('th', {}, '尺寸'), h('th', { class: 'num' }, '生成数'), h('th', {}, '操作'))),
        h('tbody', {}, ...rows)),
    );
  }

  // ---------- 模板编辑器 ----------
  const editorBody = h('div');
  function buildEditor(): void {
    const kindSel = selectRow<DefectKind>({
      label: '缺陷类型', value: editing.kind,
      options: [{ value: 'point', label: '点 Mura' }, { value: 'line', label: '线 Mura' }, { value: 'block', label: '块 Mura' }],
      onChange: (v) => {
        editing.kind = v;
        if (v === 'point') { editing.sizeWMm = 2; editing.sizeHMm = 2; }
        else if (v === 'line') { editing.sizeWMm = 24; editing.sizeHMm = 1.4; editing.angleDeg = 0; }
        else { editing.sizeWMm = 22; editing.sizeHMm = 16; }
        buildEditor();
      },
    });
    const polSel = selectRow<Polarity>({
      label: '亮 / 暗', value: editing.polarity,
      options: [{ value: 'dark', label: '暗 Mura（亮度偏低）' }, { value: 'bright', label: '亮 Mura（亮度偏高）' }],
      onChange: (v) => { editing.polarity = v; },
    });
    const shapeSel = selectRow<ProfileShape>({
      label: '轮廓形状', value: editing.shape,
      options: [{ value: 'gaussian', label: '高斯（柔和边缘）' }, { value: 'flat', label: '平顶/超高斯（边界清晰）' }],
      onChange: (v) => { editing.shape = v; },
    });

    const contrast = sliderRow({
      label: '对比度（驱动码偏移 ΔG）', value: editing.contrastCode, min: 1, max: 40, step: 1,
      format: (v) => `Δcode ${v}（灰阶 128 时约 ${(2.2 * v / 128 * 100).toFixed(1)}% Weber）`,
      onChange: (v) => { editing.contrastCode = v; },
    });
    const count = sliderRow({ label: '测试集生成数量', value: editing.count, min: 1, max: 24, step: 1, onChange: (v) => { editing.count = v; } });

    const sizeControls: HTMLElement[] = [];
    if (editing.kind === 'point') {
      sizeControls.push(sliderRow({ label: '点直径', value: editing.sizeWMm, min: 0.5, max: 12, step: 0.1, unit: 'mm', onChange: (v) => { editing.sizeWMm = v; editing.sizeHMm = v; } }).row);
    } else if (editing.kind === 'line') {
      sizeControls.push(sliderRow({ label: '线长度', value: editing.sizeWMm, min: 4, max: 80, step: 1, unit: 'mm', onChange: (v) => { editing.sizeWMm = v; } }).row);
      sizeControls.push(sliderRow({ label: '线宽度', value: editing.sizeHMm, min: 0.5, max: 4, step: 0.1, unit: 'mm', onChange: (v) => { editing.sizeHMm = v; } }).row);
      sizeControls.push(sliderRow({ label: '走向角度', value: editing.angleDeg, min: 0, max: 180, step: 1, unit: '°', onChange: (v) => { editing.angleDeg = v; } }).row);
    } else {
      sizeControls.push(sliderRow({ label: '块宽度', value: editing.sizeWMm, min: 4, max: 80, step: 1, unit: 'mm', onChange: (v) => { editing.sizeWMm = v; } }).row);
      sizeControls.push(sliderRow({ label: '块高度', value: editing.sizeHMm, min: 4, max: 60, step: 1, unit: 'mm', onChange: (v) => { editing.sizeHMm = v; } }).row);
    }

    const nameInput = h('input', { type: 'text', value: editing.name }) as HTMLInputElement;
    nameInput.addEventListener('input', () => { editing.name = nameInput.value; });

    editorBody.replaceChildren(
      h('div', { class: 'ctrl-row' }, h('div', { class: 'ctrl-head' }, h('label', {}, '模板名称')), nameInput),
      h('div', { class: 'grid grid-2' }, kindSel, polSel),
      shapeSel, contrast.row, ...sizeControls, count.row,
      h('div', { class: 'btn-row' },
        button('💾 保存模板', () => { void saveTemplate(); }, 'primary'),
        button('＋ 新建', () => { editing = blankTemplate(); buildEditor(); }, 'ghost'),
      ),
    );
  }

  async function saveTemplate(): Promise<void> {
    if (!editing.name.trim()) { toast('请填写模板名称', 'err'); return; }
    await db.saveTemplate(editing);
    await ctx.reloadTemplates();
    renderTable();
    toast(`模板「${editing.name}」已保存`, 'ok');
  }

  // ---------- 测试集生成 ----------
  const seedInput = h('input', { type: 'number', value: String(ctx.state.seed), class: 'num-input', style: 'width:140px' }) as HTMLInputElement;
  const graySlider = sliderRow({
    label: '测试灰阶', value: ctx.state.gray, min: 8, max: 255, step: 1,
    format: (v) => `G${v}（${(Math.pow(v / 255, 2.2) * 100).toFixed(1)}% 线性亮度）`,
    onChange: (v) => { ctx.state.gray = v; },
  });
  const presetSel = selectRow<string>({
    label: '色偏预设', value: ctx.state.colorPresetId,
    options: COLOR_PRESETS.map((p) => ({ value: p.id, label: p.name })),
    onChange: (v) => { ctx.state.colorPresetId = v; },
  });
  const summaryEl = h('div', { class: 'kv' });
  function refreshSummary(): void {
    const set = ctx.state.testSet;
    if (!set) { summaryEl.replaceChildren(h('dt', {}, '状态'), h('dd', {}, '尚未生成')); return; }
    const byKind = { point: 0, line: 0, block: 0 };
    const dark = set.defects.filter((d) => d.polarity === 'dark').length;
    for (const d of set.defects) byKind[d.kind]++;
    summaryEl.replaceChildren(
      h('dt', {}, '真值缺陷总数'), h('dd', { class: 'ok-text' }, String(set.defects.length)),
      h('dt', {}, '点 / 线 / 块'), h('dd', {}, `${byKind.point} / ${byKind.line} / ${byKind.block}`),
      h('dt', {}, '暗 / 亮'), h('dd', {}, `${dark} / ${set.defects.length - dark}`),
      h('dt', {}, '种子 / 灰阶'), h('dd', {}, `${set.seed} / G${set.grayCode}`),
    );
    drawTruthMap(mapCanvas, ctx);
  }

  function generate(): void {
    ctx.state.seed = parseInt(seedInput.value, 10) || Math.floor(Math.random() * 1e9);
    seedInput.value = String(ctx.state.seed);
    ctx.state.testSet = null;
    const set = ctx.ensureDefaultTestSet(true);
    toast(`已生成 ${set.defects.length} 个带已知真值的缺陷`, 'ok');
    refreshSummary();
  }

  const genCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '测试集生成（已知真值）'), h('span', { class: 'tag' }, 'Deterministic Seed')),
    h('div', { class: 'card-body' },
      h('div', { class: 'ctrl-row inline' }, h('label', {}, '随机种子'), seedInput,
        button('🎲 随机', () => { seedInput.value = String(Math.floor(Math.random() * 1e9)); }, 'sm')),
      graySlider.row, presetSel,
      h('div', { class: 'btn-row', style: 'margin:6px 0 12px' },
        button('🧪 生成测试集', generate, 'primary'),
        button('前往成像仿真 →', () => ctx.navigate('imaging'), 'ghost'),
      ),
      h('hr', { class: 'hr' }),
      summaryEl,
      h('div', { style: 'margin-top:12px' }, h('div', { class: 'subsection-title' }, '真值分布图（按面板物理坐标）'), mapCanvas),
    ),
  );

  const libCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '缺陷模板库'), h('span', { class: 'spacer' }), h('span', { class: 'run-pill' }, `${ctx.state.templates.length} 个模板`)),
    h('div', { class: 'card-body tight' }, tableWrap),
  );
  const editorCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '模板参数编辑'), h('span', { class: 'tag' }, '可调')),
    h('div', { class: 'card-body' }, editorBody),
  );

  root.append(
    h('div', { class: 'grid grid-main-side-2' },
      h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, libCard, editorCard),
      genCard,
    ),
  );

  renderTable();
  buildEditor();
  refreshSummary();
}
