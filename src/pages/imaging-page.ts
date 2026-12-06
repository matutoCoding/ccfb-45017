// 页面 3：成像仿真 —— 相机分辨率/镜头/对焦/曝光 → WGSL 成像链 → 原始图 / 平场+摩尔纹后图
import type { AppContext } from '../app/context';
import type { CameraParams } from '../core/types';
import { COLOR_PRESETS } from '../core/types';
import { CAMERA_RES_PRESETS, autoDistanceMm, cameraGeometry } from '../core/model';
import { scaleDetectToCamera } from '../core/params';
import { h, button, sliderRow, selectRow, toggleRow, toast } from '../ui/dom';
import { ImageViewer, type BoxOverlay } from '../ui/viewer';

export function mountImagingPage(ctx: AppContext, root: HTMLElement): void {
  const cam = ctx.state.cam;
  const prep = ctx.state.prep;

  const rawCanvas = h('canvas', { class: 'viewer' }) as HTMLCanvasElement;
  const procCanvas = h('canvas', { class: 'viewer' }) as HTMLCanvasElement;
  const rawViewer = new ImageViewer(rawCanvas);
  const procViewer = new ImageViewer(procCanvas);
  let showTruth = false;

  const infoStrip = h('div', { class: 'stat-grid' });
  const runBtn = button('📷 拍摄面板（WGSL 成像 + 检测）', () => { void shoot(); }, 'primary');
  const progress = h('div', { class: 'progress-bar' }, h('div', {}));
  progress.style.display = 'none';

  function setBusy(b: boolean, msg = 'WGSL 计算中…'): void {
    runBtn.disabled = b;
    progress.style.display = b ? 'block' : 'none';
    (progress.firstElementChild as HTMLElement).style.width = b ? '60%' : '100%';
    if (b) toast(msg, 'info', 1200);
  }

  function truthMarks(): { x: number; y: number; color: string; label?: string; shape?: 'cross' | 'circle' }[] {
    const last = ctx.state.last;
    if (!last) return [];
    const { cap, testSet } = last;
    return testSet.defects.map((d) => {
      const g = cap.geometry;
      const x = cap.width / 2 + d.cxMm / g.mmPerPx;
      const y = cap.height / 2 + d.cyMm / g.mmPerPx;
      return { x, y, color: d.polarity === 'bright' ? '#fbbf24' : '#38bdf8', shape: 'cross' as const };
    });
  }

  function renderResult(): void {
    const last = ctx.state.last;
    if (!last) {
      rawViewer.show(new Uint8ClampedArray(0), 1, 1);
      procViewer.show(new Uint8ClampedArray(0), 1, 1);
      return;
    }
    const { cap, metrics } = last;
    rawViewer.show(cap.rawRGBA, cap.width, cap.height, [], []);
    procViewer.show(cap.procRGBA, cap.width, cap.height, [], showTruth ? truthMarks() : []);
    const g = cap.geometry;
    infoStrip.replaceChildren(
      stat('成像后端', cap.backend === 'webgpu' ? 'WebGPU/WGSL' : 'CPU 参考', cap.backend === 'webgpu' ? 'ok' : 'warn'),
      stat('成像耗时', `${cap.captureMs.toFixed(0)} ms`, `${cap.width}×${cap.height}`),
      stat('像素尺度', `${g.mmPerPx.toFixed(3)} mm/px`, `覆盖 ${g.coverageWMm.toFixed(0)}×${g.coverageHMm.toFixed(0)} mm`),
      stat('PSF σ', `${g.psfSigmaPx.toFixed(2)} px`, `对焦+镜头综合`),
      stat('真值 / 命中', `${metrics.truthCount} / ${metrics.matchedCount}`, `漏检率 ${(metrics.missRate * 100).toFixed(1)}%`, metrics.missRate < 0.02 ? 'ok' : 'bad'),
      stat('误检数', String(metrics.fpCount), `检测 ${metrics.detectMs.toFixed(0)} ms`, metrics.fpCount < 80 ? 'ok' : 'warn'),
    );
  }

  function stat(label: string, value: string, sub?: string, tone?: 'ok' | 'bad' | 'warn'): HTMLElement {
    return h('div', { class: `stat-card ${tone ? `tone-${tone}` : ''}` },
      h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value', style: 'font-size:20px' }, value),
      sub ? h('div', { class: 'stat-sub' }, sub) : null);
  }

  async function shoot(): Promise<void> {
    setBusy(true, '正在 WGSL 成像与检测…');
    try {
      // 确保测试集与当前面板/灰阶一致
      ctx.state.testSet = null;
      const last = await ctx.runEvaluation({ onProgress: (m) => toast(m, 'info', 900) });
      renderResult();
      ctx.toast(`拍摄完成：漏检 ${(last.metrics.missRate * 100).toFixed(1)}%，检测 ${last.metrics.detectMs.toFixed(0)}ms`,
        last.metrics.missRate < 0.02 ? 'ok' : 'warn');
    } catch (e) {
      ctx.toast('成像失败：' + (e instanceof Error ? e.message : String(e)), 'err', 6000);
    } finally {
      setBusy(false);
    }
  }

  // ---------- 相机控件 ----------
  const resSel = selectRow<string>({
    label: '相机分辨率', value: `${cam.resX}x${cam.resY}`,
    options: CAMERA_RES_PRESETS.map((p) => ({ value: `${p.resX}x${p.resY}`, label: p.label })),
    onChange: (v) => {
      const p = CAMERA_RES_PRESETS.find((q) => `${q.resX}x${q.resY}` === v)!;
      cam.resX = p.resX; cam.resY = p.resY; cam.sensorPitchUm = p.sensorPitchUm;
      // 像素域检测参数随分辨率缩放
      Object.assign(ctx.state.det, scaleDetectToCamera(ctx.state.det, { resX: p.resX }));
      toast(`已切换 ${p.label}，检测像素参数已按比例缩放`, 'info');
    },
  });

  const lensControls = h('div');
  function lensSliders(): void {
    lensControls.replaceChildren(
      sliderRow({ label: '镜头焦距', value: cam.focalMm, min: 16, max: 100, step: 1, unit: 'mm', onChange: (v) => { cam.focalMm = v; } }).row,
      sliderRow({ label: '拍摄距离', value: cam.distanceMm, min: 300, max: 8000, step: 10, unit: 'mm',
        onChange: (v) => { cam.distanceMm = v; updateGeomHint(); } }).row,
      sliderRow({ label: '构图边距', value: cam.frameMargin, min: 1, max: 1.25, step: 0.01, format: (v) => `${(v * 100).toFixed(0)}%`,
        onChange: (v) => { cam.frameMargin = v; updateGeomHint(); } }).row,
      sliderRow({ label: '对焦离焦 σ', value: cam.focusSigmaPx, min: 0, max: 3, step: 0.05, format: (v) => `${v.toFixed(2)} px`,
        onChange: (v) => { cam.focusSigmaPx = v; } }).row,
      sliderRow({ label: '镜头 MTF 模糊 σ', value: cam.lensSigmaPx, min: 0, max: 1.5, step: 0.05, format: (v) => `${v.toFixed(2)} px`,
        onChange: (v) => { cam.lensSigmaPx = v; } }).row,
      sliderRow({ label: '曝光增益', value: cam.exposureGain, min: 0.25, max: 3, step: 0.05, format: (v) => `${v.toFixed(2)}×`,
        onChange: (v) => { cam.exposureGain = v; } }).row,
      sliderRow({ label: '传感器噪声 σ', value: cam.noiseSigma, min: 0, max: 0.02, step: 0.0002, format: (v) => v.toFixed(4),
        onChange: (v) => { cam.noiseSigma = v; } }).row,
      sliderRow({ label: 'PRNU 像素响应不均', value: cam.prnuAmt, min: 0, max: 0.06, step: 0.001, format: (v) => `${(v * 100).toFixed(1)}%`,
        onChange: (v) => { cam.prnuAmt = v; } }).row,
      sliderRow({ label: '镜头暗角', value: cam.vignetteAmt, min: 0, max: 0.3, step: 0.01, format: (v) => `${(v * 100).toFixed(0)}%`,
        onChange: (v) => { cam.vignetteAmt = v; } }).row,
    );
  }
  const geomHint = h('div', { class: 'ctrl-hint' });
  function updateGeomHint(): void {
    const g = cameraGeometry(ctx.currentPanel(), cam);
    geomHint.textContent = `当前构图覆盖 ${g.coverageWMm.toFixed(0)}×${g.coverageHMm.toFixed(0)}mm（面板 ${ctx.currentPanel().widthMm.toFixed(0)}×${ctx.currentPanel().heightMm.toFixed(0)}mm），${g.mmPerPx.toFixed(3)} mm/px`;
  }

  const prepControls = h('div');
  function prepSliders(): void {
    prepControls.replaceChildren(
      sliderRow({ label: '平场校正强度', value: prep.ffcStrength, min: 0, max: 1, step: 0.01, format: (v) => `${(v * 100).toFixed(0)}%`,
        hint: '按合成平场增益图（暗角+PRNU）做 (I−暗电平)/G 校正',
        onChange: (v) => { prep.ffcStrength = v; } }).row,
      toggleRow('启用摩尔纹去除（高斯低通）', prep.moireEnabled, (v) => { prep.moireEnabled = v; moireSliderWrap.style.opacity = v ? '1' : '.45'; }, '抑制亚像素采样产生的摩尔纹/彩色混叠'),
      (() => {
        const s = sliderRow({ label: '摩尔纹低通 σ', value: prep.moireSigma, min: 0, max: 3, step: 0.05, format: (v) => `${v.toFixed(2)} px`,
          onChange: (v) => { prep.moireSigma = v; } });
        moireSliderWrap = s.row;
        return s.row;
      })(),
    );
  }
  let moireSliderWrap: HTMLElement;

  const graySlider = sliderRow({
    label: '灰阶（驱动码）', value: ctx.state.gray, min: 8, max: 255, step: 1,
    format: (v) => `G${v}`,
    onChange: (v) => { ctx.state.gray = v; },
  });
  const presetSel = selectRow<string>({
    label: '色偏', value: ctx.state.colorPresetId,
    options: COLOR_PRESETS.map((p) => ({ value: p.id, label: p.name })),
    onChange: (v) => { ctx.state.colorPresetId = v; },
  });

  const autoFrameBtn = button('🎯 自动构图（按面板反推距离）', () => {
    cam.distanceMm = autoDistanceMm(ctx.currentPanel(), cam);
    lensSliders(); updateGeomHint();
    toast(`已设置拍摄距离 ${cam.distanceMm}mm`, 'ok');
  }, 'sm');

  const rawCard = h('section', { class: 'card' },
    h('div', { class: 'viewer-toolbar' }, h('span', { class: 'title' }, '① 相机原始图（曝光+平场+噪声+摩尔纹）'), h('span', { class: 'spacer' }),
      h('span', { class: 'run-pill', id: 'raw-dim' })),
    h('div', { class: 'card-body tight' }, h('div', { class: 'viewer-wrap' }, rawCanvas)));
  const procCard = h('section', { class: 'card' },
    h('div', { class: 'viewer-toolbar' }, h('span', { class: 'title' }, '② 平场校正 + 摩尔纹去除后（检测输入）'), h('span', { class: 'spacer' }),
      toggleRow('叠加真值', showTruth, (v) => { showTruth = v; const last = ctx.state.last; if (last) procViewer.show(last.cap.procRGBA, last.cap.width, last.cap.height, [], v ? truthMarks() : []); })),
    h('div', { class: 'card-body tight' }, h('div', { class: 'viewer-wrap' }, procCanvas)));

  const controlCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '成像参数'), h('span', { class: 'tag' }, 'Camera / Lens / ISP')),
    h('div', { class: 'card-body' },
      resSel,
      h('div', { class: 'btn-row', style: 'margin:0 0 12px' }, autoFrameBtn),
      lensControls, geomHint,
      h('hr', { class: 'hr' }),
      h('div', { class: 'subsection-title' }, '成像预处理'),
      prepControls,
      h('hr', { class: 'hr' }),
      graySlider.row, presetSel,
      h('div', { style: 'margin-top:14px' }, runBtn),
      progress,
      h('div', { class: 'btn-row', style: 'margin-top:10px' },
        button('⚙ 前往检测算法调参 →', () => ctx.navigate('detect'), 'ghost'),
        button('👁 人眼对比 →', () => ctx.navigate('eye'), 'ghost'),
      ),
    ),
  );

  root.append(
    infoStrip,
    h('div', { class: 'grid grid-main-side' },
      h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, rawCard, procCard),
      controlCard,
    ),
  );

  lensSliders();
  prepSliders();
  updateGeomHint();
  renderResult();
  if (ctx.state.last) {
    const last = ctx.state.last;
    (rawCard.querySelector('#raw-dim') as HTMLElement).textContent = `${last.cap.width}×${last.cap.height}`;
  }
}
