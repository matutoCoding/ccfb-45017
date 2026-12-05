/** 可视化诊断: 导出校正图/差分/掩膜+真值 PNG 供直接查看 */
import { writeFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { defaultPanels } from '../core/defaults';
import { generateBenchmarkTrials } from '../core/generator';
import { captureCpu } from '../core/pipeline-cpu';
import { computeResiduals, detectFromMaps, rasterizeTruth } from '../core/detect';
import { computeMapping } from '../core/model';
import { defaultDetect } from '../core/defaults';

/* ---- 极简 PNG 编码(RGBA) ---- */
const crcTable: number[] = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function writePng(path: string, w: number, h: number, rgba: Uint8Array | Buffer) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (1 + w * 4) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0)),
  ]);
  writeFileSync(path, png);
  console.log('wrote', path, w + 'x' + h);
}

function downscale(img: Float32Array, W: number, H: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const y0 = (y * H / dh) | 0, y1 = Math.max(y0 + 1, ((y + 1) * H / dh) | 0);
    for (let x = 0; x < dw; x++) {
      const x0 = (x * W / dw) | 0, x1 = Math.max(x0 + 1, ((x + 1) * W / dw) | 0);
      let s = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { s += img[yy * W + xx]; n++; }
      out[y * dw + x] = s / n;
    }
  }
  return out;
}

function grayPng(v: Float32Array, w: number, h: number, lo: number, hi: number): Uint8Array {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    let g = (v[i] - lo) / (hi - lo);
    g = Math.max(0, Math.min(1, g));
    const b = (g * 255) | 0;
    rgba[i * 4] = b; rgba[i * 4 + 1] = b; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

const panels = defaultPanels();
const trials = generateBenchmarkTrials(panels, 45017);
const t64 = trials.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 64)!;
const t32 = trials.find((t) => t.panel.id === 'panel-4k-stripe' && t.gray === 32)!;

for (const [tag, trial] of [['g64', t64], ['g32', t32]] as const) {
  const out = captureCpu(trial);
  const W = trial.imaging.camW, H = trial.imaging.camH;
  const maps = computeResiduals(out.corrected, W, H, 140);
  const DW = 960, DH = 540;
  writePng(`debug-${tag}-corrected.png`, DW, DH, grayPng(downscale(out.corrected, W, H, DW, DH), DW, DH, 0, 1));
  // diff 用对称窗
  const dd = downscale(maps.diff, W, H, DW, DH);
  let mx = 0.004;
  for (const v of maps.diff) mx = Math.max(mx, Math.abs(v));
  writePng(`debug-${tag}-diff.png`, DW, DH, grayPng(dd, DW, DH, -mx * 0.5, mx * 0.5));
  // 掩膜 + 真值
  const p = { ...defaultDetect(), thresholdMode: 'absolute' as const, threshold: 0.0026, adaptiveK: 0, bgSigma: 140, minArea: 12 };
  const res = detectFromMaps(maps, trial, p);
  const mapping = computeMapping(trial.panel, trial.imaging);
  const { label } = rasterizeTruth(trial, W, H, mapping);
  const rgba = new Uint8Array(DW * DH * 4);
  const md = downscale(res.mask, W, H, DW, DH);
  const tl = downscale(label as unknown as Float32Array, W, H, DW, DH);
  for (let i = 0; i < DW * DH; i++) {
    let r = 30, g = 30, b = 34;
    if (tl[i] > 0.5) { r = 0; g = 220; b = 80; }        // 真值绿
    if (md[i] > 0.35) { r = 255; g = 60; b = 60; }      // 检测红
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = 255;
  }
  writePng(`debug-${tag}-mask.png`, DW, DH, rgba);
  console.log(tag, 'components', res.components.length, 'TP', res.tp, 'FN', res.fn, 'FP', res.fp, 'effT', res.effThreshold);
}
