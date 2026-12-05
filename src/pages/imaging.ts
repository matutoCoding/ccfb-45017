/** 页面 3: 成像仿真 —— 相机分辨率/镜头/对焦/曝光/噪声/色偏, 平场校正与摩尔纹去除 */
import { h, btn, card, badge, toast, slider, selectField, numberField, checkboxField, icon } from '../ui/dom';
import { ImageViewer } from '../ui/viewer';
import { state } from '../state';
import { COLOR_PRESETS, computeMapping } from '../core/model';
import type { ImagingParams } from '../core/types';

function floatToGrayRGBA(v: Float32Array, W: number, H: number, gain = 1): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < v.length; i++) {
    const g = Math.max(0, Math.min(255, v[i] * gain * 255)) | 0;
    const o = i * 4;
    rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = 255;
  }
  return rgba;
}

function flatThumb(flat: Float32Array, W: number, H: number): HTMLCanvasElement {
  const c = h('canvas', { style: { width: '100%', height: '90px', borderRadius: '8px', border: '1px solid var(--border-soft)', background: '#07090f' } }) as HTMLCanvasElement;
  const dw = 260, dh = Math.max(60, Math.round((dw * H) / W));
  c.width = dw; c.height = dh;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(dw, dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(W - 1, (x / dw * W) | 0);
      const sy = Math.min(H - 1, (y / dh * H) | 0);
      const v = flat[sy * W + sx];
      const g = Math.max(0, Math.min(255, (v - 0.85) / 0.3 * 255)) | 0;
      const o = (y * dw + x) * 4;
      img.data[o] = g * 0.7; img.data[o + 1] = g * 0.9; img.data[o + 2] = g; img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export function renderImagingPage(root: HTMLElement): void | (() => void) {
  const img = state.imaging;
  const page = h('div', { class: 'page' });

  const viewer = new ImageViewer();
  let viewMode: 'camera' | 'corrected' = 'camera';
  let lastOut = state.session.imaging;

  const statusLine = h('div', { class: 'stat-inline' }, []);
  const shootBtn = btn('📷 拍摄成像 (WGSL)', async () => {
    shootBtn.disabled = true;
    try {
      const out = await state.captureCurrent(state.gray);
      lastOut = out;
      viewer.setImage(out.displayRGBA, out.width, out.height);
      viewer.setOverlays({});
      viewMode = 'camera';
      tabCamera.classList.add('active'); tabCorrected.classList.remove('active');
      renderStatus(out);
      toast(`成像完成: ${out.width}×${out.height}, ${Math.round(out.imagingMs)}ms (${out.backend})`, 'ok');
    } catch (e) {
      toast('成像失败: ' + (e instanceof Error ? e.message : String(e)), 'err');
      console.error(e);
    } finally {
      shootBtn.disabled = false;
    }
  }, 'primary');

  const renderStatus = (out = state.session.imaging) => {
    statusLine.innerHTML = '';
    if (!out) { statusLine.appendChild(h('span', { class: 'muted', text: '尚未拍摄' })); return; }
    const m = out.mapping;
    statusLine.append(
      h('span', {}, ['后端: ', h('b', { text: out.backend === 'webgpu' ? 'WebGPU/WGSL' : 'CPU' })]),
      h('span', {}, ['成像耗时: ', h('b', { class: 'mono', text: `${Math.round(out.imagingMs)} ms` })]),
      h('span', {}, ['映射: ', h('b', { class: 'mono', text: `kx=${m.kx.toFixed(3)} ky=${m.ky.toFixed(3)}` })]),
      h('span', {}, ['PSF σ: ', h('b', { class: 'mono', text: `${m.psfSigma.toFixed(2)} px` })]),
      h('span', {}, ['FOV: ', h('b', { class: 'mono', text: `${m.fovWmm.toFixed(0)}×${m.fovHmm.toFixed(0)} mm` })]),
    );
    flatHost.innerHTML = '';
    flatHost.appendChild(flatThumb(out.flat, out.width, out.height));
  };

  const tabCamera = h('button', { class: 'tab active', text: '相机输出' });
  const tabCorrected = h('button', { class: 'tab', text: '平场校正 + 去摩尔纹' });
  const tabs = h('div', { class: 'tabs' }, [tabCamera, tabCorrected]);
  tabCamera.addEventListener('click', () => {
    viewMode = 'camera'; tabCamera.classList.add('active'); tabCorrected.classList.remove('active');
    if (lastOut) viewer.setImage(lastOut.displayRGBA, lastOut.width, lastOut.height);
  });
  tabCorrected.addEventListener('click', () => {
    viewMode = 'corrected'; tabCorrected.classList.add('active'); tabCamera.classList.remove('active');
    if (lastOut) viewer.setImage(floatToGrayRGBA(lastOut.corrected, lastOut.width, lastOut.height), lastOut.width, lastOut.height);
  });

  const flatHost = h('div');
  const graySlider = slider({
    label: '面板灰阶 (低灰阶 Mura 更明显)', value: state.gray, min: 16, max: 255, step: 1,
    format: (v) => `${v}/255 (${(v / 255 * 100).toFixed(0)}%)`,
    onChange: (v) => { state.gray = v; state.persistSettings(); grayVal.textContent = `G=${v}`; },
  });
  const grayVal = h('span', { class: 'badge badge-info mono', text: `G=${state.gray}` });

  // 相机分辨率
  const camW = numberField('相机宽 px', img.camW, (v) => { img.camW = v; state.persistSettings(); }, { min: 64, max: 7680 });
  const camH = numberField('相机高 px', img.camH, (v) => { img.camH = v; state.persistSettings(); }, { min: 64, max: 4320 });
  const resPresets = h('div', { class: 'btn-row' }, [
    btn('4K', () => { img.camW = 3840; img.camH = 2160; syncNum(camW, camH, img); state.persistSettings(); }, 'btn-sm ghost'),
    btn('2K', () => { img.camW = 2560; img.camH = 1440; syncNum(camW, camH, img); state.persistSettings(); }, 'btn-sm ghost'),
    btn('FHD', () => { img.camW = 1920; img.camH = 1080; syncNum(camW, camH, img); state.persistSettings(); }, 'btn-sm ghost'),
    btn('手机', () => { img.camW = 1080; img.camH = 2340; syncNum(camW, camH, img); state.persistSettings(); }, 'btn-sm ghost'),
  ]);

  const fitChk = checkboxField('自动取景(FOV=面板尺寸)', img.fitPanel, (v) => { img.fitPanel = v; state.persistSettings(); });
  const sensorW = numberField('传感器宽 mm', img.sensorWidthMm, (v) => { img.sensorWidthMm = v; state.persistSettings(); }, { step: 0.1 });
  const focal = slider({ label: '镜头焦距 mm', value: img.focalMm, min: 8, max: 200, step: 1, onChange: (v) => { img.focalMm = v; state.persistSettings(); } });
  const wd = slider({ label: '工作距离 mm', value: img.workingDistanceMm, min: 100, max: 2000, step: 10, onChange: (v) => { img.workingDistanceMm = v; state.persistSettings(); } });
  const aperture = slider({ label: '光圈 F 值', value: img.apertureF, min: 1.4, max: 16, step: 0.1, format: (v) => `F${v.toFixed(1)}`, onChange: (v) => { img.apertureF = v; state.persistSettings(); } });
  const focus = slider({ label: '对焦(离焦量)', value: img.focus, min: 0, max: 100, step: 1, format: (v) => `${v}`, onChange: (v) => { img.focus = v; state.persistSettings(); } });
  const lensBase = slider({ label: '镜头残余 PSF σ', value: img.lensBaseSigma, min: 0, max: 2, step: 0.05, format: (v) => `${v.toFixed(2)} px`, onChange: (v) => { img.lensBaseSigma = v; state.persistSettings(); } });
  const exposure = slider({ label: '曝光增益', value: img.exposureGain, min: 0.2, max: 3, step: 0.05, format: (v) => `${v.toFixed(2)}×`, onChange: (v) => { img.exposureGain = v; state.persistSettings(); } });
  const noise = slider({ label: '读出噪声 σ', value: img.noiseSigma, min: 0, max: 0.02, step: 0.0002, format: (v) => v.toFixed(4), onChange: (v) => { img.noiseSigma = v; state.persistSettings(); } });
  const shotK = slider({ label: '散粒噪声系数', value: img.shotNoiseK, min: 0, max: 0.02, step: 0.0005, format: (v) => v.toFixed(4), onChange: (v) => { img.shotNoiseK = v; state.persistSettings(); } });
  const flatChk = checkboxField('平场校正(除以增益图)', img.flatCorrection, (v) => { img.flatCorrection = v; state.persistSettings(); });
  const dm = slider({ label: '摩尔纹去除强度', value: img.demoireStrength, min: 0, max: 1.5, step: 0.05, format: (v) => v.toFixed(2), onChange: (v) => { img.demoireStrength = v; state.persistSettings(); } });

  // 色偏预设
  const colorHost = h('div', { class: 'btn-row' });
  const setSlider = (root: HTMLElement, v: number) => {
    const input = root.querySelector('input') as HTMLInputElement | null;
    if (input) input.value = String(v);
    const lab = root.querySelector('.slider-value') as HTMLElement | null;
    if (lab) lab.textContent = v.toFixed(2);
  };
  const renderColorPresets = () => {
    colorHost.innerHTML = '';
    for (const c of COLOR_PRESETS) {
      colorHost.appendChild(btn(c.name, () => {
        img.colorR = c.r; img.colorG = c.g; img.colorB = c.b;
        state.persistSettings(); renderColorPresets();
        setSlider(rSlider, c.r); setSlider(gSlider, c.g); setSlider(bSlider, c.b);
        toast(`色偏: ${c.name} (${c.desc})`, 'info');
      }, 'btn-sm ghost'));
    }
  };
  renderColorPresets();
  const rSlider = slider({ label: 'R 增益', value: img.colorR, min: 0.8, max: 1.2, step: 0.01, format: (v) => v.toFixed(2), onChange: (v) => { img.colorR = v; state.persistSettings(); } });
  const gSlider = slider({ label: 'G 增益', value: img.colorG, min: 0.8, max: 1.2, step: 0.01, format: (v) => v.toFixed(2), onChange: (v) => { img.colorG = v; state.persistSettings(); } });
  const bSlider = slider({ label: 'B 增益', value: img.colorB, min: 0.8, max: 1.2, step: 0.01, format: (v) => v.toFixed(2), onChange: (v) => { img.colorB = v; state.persistSettings(); } });

  const left = card('成像参数', [
    h('div', { class: 'row', style: { justifyContent: 'space-between' } }, [
      h('strong', { text: state.currentPanel().name }), grayVal,
    ]),
    graySlider,
    h('div', { class: 'divider' }),
    h('div', { class: 'field-label', text: '相机分辨率' }),
    h('div', { class: 'form-grid' }, [camW, camH]),
    resPresets,
    h('div', { class: 'divider' }),
    fitChk, sensorW, focal, wd, aperture, focus, lensBase,
    h('div', { class: 'divider' }),
    exposure, noise, shotK,
    h('div', { class: 'divider' }),
    h('div', { class: 'field-label', text: '色偏(白点/通道增益)' }),
    colorHost, rSlider, gSlider, bSlider,
    h('div', { class: 'divider' }),
    flatChk, flatHost, dm,
    shootBtn,
    btn('前往检测算法页 →', () => { location.hash = '#/detect'; }, 'ghost'),
  ]);

  const right = h('div', { class: 'col', style: { minWidth: 0 } }, [
    card('相机拍摄结果', [
      h('div', { class: 'row', style: { justifyContent: 'space-between' } }, [tabs, badge(state.session.backendKind === 'webgpu' ? 'WebGPU WGSL' : 'CPU', state.session.backendKind === 'webgpu' ? 'info' : 'warn')]),
      viewer.root,
      h('div', { class: 'viewer-legend' }, [
        h('span', { class: 'legend-item' }, [h('span', { class: 'legend-swatch', style: { background: 'linear-gradient(90deg,#111,#888)' } }), '灰度=相机亮度信号']),
        h('span', { class: 'legend-item', text: '滚轮缩放 · 拖拽平移' }),
      ]),
      statusLine,
    ]),
    card('仿真说明', [
      h('div', { class: 'note' }, [
        '· 成像链路(WGSL compute): 面板坐标映射 → 缺陷场(点/线/块解析形状) → 子像素/摩尔纹层 → 平场增益(渐晕+PRNU) → 曝光/色偏 → 哈希噪声 → 平场校正 → 高斯低通去摩尔纹。',
        h('br'),
        '· 调参后点击「拍摄成像」重新仿真; 灰阶越低, 缺陷相对对比度越高(低灰阶 Mura 更明显)。',
        h('br'),
        '· 拍摄结果会送入检测页; 检测参数调整无需重新成像(复用校正图与残差)。',
      ]),
    ]),
  ]);

  page.appendChild(h('div', { class: 'grid grid-control-view' }, [left, right]));
  root.appendChild(page);

  if (lastOut) {
    viewer.setImage(lastOut.displayRGBA, lastOut.width, lastOut.height);
    renderStatus(lastOut);
  } else {
    // 首次进入自动拍摄一次(使用当前默认参数)
    void state.captureCurrent(state.gray).then((out) => {
      lastOut = out;
      viewer.setImage(out.displayRGBA, out.width, out.height);
      renderStatus(out);
    }).catch((e) => console.error('自动拍摄失败', e));
  }

  const unsub = state.subscribe(() => {
    shootBtn.disabled = state.session.busy;
  });
  return unsub;
}

function syncNum(wrap: HTMLElement, hwrap: HTMLElement, img: ImagingParams): void {
  const wi = wrap.querySelector('input') as HTMLInputElement;
  const hi = hwrap.querySelector('input') as HTMLInputElement;
  wi.value = String(img.camW); hi.value = String(img.camH);
}
