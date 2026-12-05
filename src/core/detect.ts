/**
 * 检测算法共享部分: 金字塔背景估计 + 多尺度差分 + 阈值/形态学 + 连通域 + 真值匹配。
 * CPU 后端直接调用; GPU 后端在 WGSL 中计算同一套金字塔/差分得到 score,
 * 阈值之后的流程两条路径共用, 保证统计口径一致。
 */
import type {
  Trial, DetectParams, DetectionResult, DetectionComponent, TruthMatch,
} from './types';
import { computeMapping, camToPanelX, camToPanelY, defectShape, type Mapping } from './model';

/* ---------------- 金字塔高斯近似模糊(CPU 参考实现, 与 WGSL 同构) ---------------- */

function boxDownsample(src: Float32Array, W: number, H: number, d: number): { data: Float32Array; w: number; h: number } {
  const w = Math.ceil(W / d);
  const h = Math.ceil(H / d);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = y * d;
    const y1 = Math.min(H, y0 + d);
    for (let x = 0; x < w; x++) {
      const x0 = x * d;
      const x1 = Math.min(W, x0 + d);
      let sum = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * W;
        for (let xx = x0; xx < x1; xx++) { sum += src[row + xx]; n++; }
      }
      out[y * w + x] = sum / n;
    }
  }
  return { data: out, w, h };
}

function gaussianBlurSmall(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const R = Math.max(1, Math.min(24, Math.ceil(2.5 * sigma)));
  const k = new Float32Array(2 * R + 1);
  let ks = 0;
  for (let i = -R; i <= R; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + R] = v; ks += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= ks;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  // H
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let t = -R; t <= R; t++) {
        const xx = Math.min(w - 1, Math.max(0, x + t));
        s += src[row + xx] * k[t + R];
      }
      tmp[row + x] = s;
    }
  }
  // V
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let t = -R; t <= R; t++) {
        const yy = Math.min(h - 1, Math.max(0, y + t));
        s += tmp[yy * w + x] * k[t + R];
      }
      out[y * w + x] = s;
    }
  }
  return out;
}

function bilinearUpsample(src: Float32Array, sw: number, sh: number, W: number, H: number): Float32Array {
  const out = new Float32Array(W * H);
  const sx = sw / W;
  const sy = sh / H;
  for (let y = 0; y < H; y++) {
    const fy = (y + 0.5) * sy - 0.5;
    const y0 = Math.floor(fy);
    const wy = fy - y0;
    const ya = Math.min(sh - 1, Math.max(0, y0));
    const yb = Math.min(sh - 1, Math.max(0, y0 + 1));
    for (let x = 0; x < W; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      const x0 = Math.floor(fx);
      const wx = fx - x0;
      const xa = Math.min(sw - 1, Math.max(0, x0));
      const xb = Math.min(sw - 1, Math.max(0, x0 + 1));
      const v00 = src[ya * sw + xa], v10 = src[ya * sw + xb];
      const v01 = src[yb * sw + xa], v11 = src[yb * sw + xb];
      const top = v00 + (v10 - v00) * wx;
      const bot = v01 + (v11 - v01) * wx;
      out[y * W + x] = top + (bot - top) * wy;
    }
  }
  return out;
}

/** 金字塔低通背景: 大尺度平滑但 O(n), CPU/WGSL 同构 */
export function pyramidBlur(src: Float32Array, W: number, H: number, sigma: number): Float32Array {
  const d = sigma > 24 ? 8 : sigma > 8 ? 4 : 2;
  const ds = boxDownsample(src, W, H, d);
  const sigmaSmall = Math.max(0.6, sigma / d);
  const blurred = gaussianBlurSmall(ds.data, ds.w, ds.h, sigmaSmall);
  return bilinearUpsample(blurred, ds.w, ds.h, W, H);
}

/**
 * 残差图: 大尺度金字塔背景(尺度 > 最大缺陷, 使块 Mura 保留在差分中)。
 * 输出有符号绝对差分 diff 与相对 score=(diff/B)。
 */
export interface ResidualMaps {
  diff: Float32Array;   // 有符号绝对残差(归一化亮度域)
  score: Float32Array;  // 有符号相对残差
  bgCoarse: Float32Array;
  bgFine: Float32Array; // 保留(细尺度背景, 供可视化/未来多尺度)
}

export function computeResiduals(corrected: Float32Array, W: number, H: number, bgSigma: number): ResidualMaps {
  const fineSigma = Math.max(2, bgSigma * 0.12);
  const bgFine = pyramidBlur(corrected, W, H, fineSigma);
  const bgCoarse = pyramidBlur(corrected, W, H, bgSigma);
  const n = corrected.length;
  const diff = new Float32Array(n);
  const score = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const d = corrected[i] - bgCoarse[i];
    diff[i] = d;
    score[i] = d / Math.max(bgCoarse[i], 1e-4);
  }
  return { diff, score, bgCoarse, bgFine };
}

/* ---------------- 阈值 / 形态学 / 连通域 ---------------- */

export function thresholdMask(score: Float32Array, corrected: Float32Array | null, W: number, H: number, p: DetectParams): Uint8Array {
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < score.length; i++) {
    let hit = false;
    if (p.thresholdMode === 'relative') {
      hit = Math.abs(score[i]) >= p.threshold;
    } else if (corrected) {
      // 绝对模式需要差分绝对值: 用 score*背景近似不可靠, 这里 score 即相对, 绝对模式由调用方传入 diff
      hit = Math.abs(score[i]) >= p.threshold; // 兜底(实际绝对模式走 thresholdMaskAbs)
    }
    if (!hit) continue;
    if (p.polarity === 'bright' && score[i] < 0) continue;
    if (p.polarity === 'dark' && score[i] > 0) continue;
    mask[i] = 1;
  }
  return mask;
}

/** 绝对亮度差阈值 */
export function thresholdMaskAbs(diff: Float32Array, W: number, H: number, p: DetectParams): Uint8Array {
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < diff.length; i++) {
    if (Math.abs(diff[i]) < p.threshold) continue;
    if (p.polarity === 'bright' && diff[i] < 0) continue;
    if (p.polarity === 'dark' && diff[i] > 0) continue;
    mask[i] = 1;
  }
  return mask;
}

/** 二值形态学开运算(先腐蚀后膨胀), 半径 r 的方形结构元 */
export function morphOpen(mask: Uint8Array, W: number, H: number, r: number): Uint8Array {
  if (r <= 0) return mask;
  const eroded = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let ok = 1;
      for (let dy = -r; dy <= r && ok; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) { ok = 0; break; }
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W || !mask[yy * W + xx]) { ok = 0; break; }
        }
      }
      eroded[y * W + x] = ok;
    }
  }
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let ok = 0;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < W && eroded[yy * W + xx]) { ok = 1; break; }
        }
        if (ok) break;
      }
      out[y * W + x] = ok;
    }
  }
  return out;
}

export interface CcResult {
  components: DetectionComponent[];
  compId: Int32Array; // 像素 -> 组件序号(1..n), 0=背景
}

/** 8-连通域 + 统计 */
export function connectedComponents(mask: Uint8Array, W: number, H: number, score: Float32Array): CcResult {
  const compId = new Int32Array(W * H);
  const comps: DetectionComponent[] = [];
  const stack: number[] = [];
  const neighbors = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];

  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || compId[start] !== 0) continue;
    const id = comps.length + 1;
    let area = 0;
    let sumScore = 0;
    let maxAbs = 0;
    let maxSigned = 0;
    let sx = 0;
    let sy = 0;
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    stack.length = 0;
    stack.push(start);
    compId[start] = id;
    while (stack.length) {
      const idx = stack.pop()!;
      const x = idx % W;
      const y = (idx / W) | 0;
      area++;
      const sv = score[idx];
      sumScore += sv;
      if (Math.abs(sv) > maxAbs) { maxAbs = Math.abs(sv); maxSigned = sv; }
      sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const [dx, dy] of neighbors) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
        const ni = ny * W + nx;
        if (mask[ni] && compId[ni] === 0) {
          compId[ni] = id;
          stack.push(ni);
        }
      }
    }
    comps.push({
      id,
      cx: sx / area, cy: sy / area,
      x0, y0, x1, y1,
      area,
      maxScore: maxAbs,
      meanScore: Math.abs(sumScore) / area,
      polarity: maxSigned >= 0 ? 'bright' : 'dark',
      overlapPixels: 0,
    });
  }
  return { components: comps, compId };
}

/** 尺寸过滤, 返回保留的组件(并重排 id 映射) */
export function filterComponents(cc: CcResult, p: DetectParams): CcResult {
  const kept = cc.components.filter((c) => {
    if (c.area < p.minArea) return false;
    if (p.maxArea > 0 && c.area > p.maxArea) return false;
    const len = Math.max(c.x1 - c.x0 + 1, c.y1 - c.y0 + 1);
    if (p.maxLength > 0 && len > p.maxLength) return false;
    return true;
  });
  if (kept.length === cc.components.length) return cc;
  const remap = new Int32Array(cc.components.length + 1);
  kept.forEach((c, i) => { remap[c.id] = i + 1; c.id = i + 1; });
  const newId = new Int32Array(cc.compId.length);
  for (let i = 0; i < newId.length; i++) {
    const old = cc.compId[i];
    if (old !== 0) newId[i] = remap[old];
  }
  return { components: kept, compId: newId };
}

/* ---------------- 真值栅格化与匹配 ---------------- */

export function rasterizeTruth(trial: Trial, W: number, H: number, mapping: Mapping): { label: Int16Array; areas: number[] } {
  const label = new Int16Array(W * H);
  const areas = new Array(trial.defects.length).fill(0);
  trial.defects.forEach((d, ti) => {
    // 由面板外接范围求相机 bbox
    const half = 0.5 * Math.hypot(d.sizeX, d.sizeY) + 6;
    const px0 = d.cx - half, px1 = d.cx + half;
    const py0 = d.cy - half, py1 = d.cy + half;
    const u0 = (px0 - mapping.ox) / mapping.kx;
    const u1 = (px1 - mapping.ox) / mapping.kx;
    const v0 = (py0 - mapping.oy) / mapping.ky;
    const v1 = (py1 - mapping.oy) / mapping.ky;
    const x0 = Math.max(0, Math.floor(Math.min(u0, u1)) - 1);
    const x1 = Math.min(W - 1, Math.ceil(Math.max(u0, u1)) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(v0, v1)) - 1);
    const y1 = Math.min(H - 1, Math.ceil(Math.max(v0, v1)) + 1);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = camToPanelX(mapping, x + 0.5);
        const py = camToPanelY(mapping, y + 0.5);
        const sh = defectShape(d, px, py);
        if (sh > 0.35) {
          const idx = y * W + x;
          // 重叠时保留形状更强的真值(用 label 正值无法存强度, 简单先到先得+大缺陷优先)
          if (label[idx] === 0) label[idx] = ti + 1;
          if (sh > 0.5) areas[ti]++;
        }
      }
    }
  });
  return { label, areas };
}

export interface MatchOutcome {
  matches: TruthMatch[];
  tp: number; fn: number; fp: number;
  missedTruthIds: string[];
}

export function matchTruth(
  comps: DetectionComponent[],
  compId: Int32Array,
  truthLabel: Int16Array,
  truthAreas: number[],
  truthIds: string[],
): MatchOutcome {
  const nT = truthIds.length;
  const nC = comps.length;
  const ov = new Float32Array(nC * nT);
  for (let i = 0; i < compId.length; i++) {
    const c = compId[i];
    const t = truthLabel[i];
    if (c > 0 && t > 0) ov[(c - 1) * nT + (t - 1)]++;
  }
  const bestTruthForComp = new Int32Array(nC).fill(-1);
  const bestOvForComp = new Float32Array(nC);
  const bestCompForTruth = new Int32Array(nT).fill(-1);
  const bestOvForTruth = new Float32Array(nT);
  for (let c = 0; c < nC; c++) {
    for (let t = 0; t < nT; t++) {
      const o = ov[c * nT + t];
      if (o > bestOvForComp[c]) { bestOvForComp[c] = o; bestTruthForComp[c] = t; }
      if (o > bestOvForTruth[t]) { bestOvForTruth[t] = o; bestCompForTruth[t] = c; }
    }
  }
  const matches: TruthMatch[] = [];
  const missed: string[] = [];
  let tp = 0;
  for (let t = 0; t < nT; t++) {
    const hitThresh = Math.max(4, Math.round(0.1 * truthAreas[t]));
    const c = bestCompForTruth[t];
    if (c >= 0 && bestOvForTruth[t] >= hitThresh) {
      tp++;
      matches.push({ truthId: truthIds[t], componentId: comps[c].id, overlap: bestOvForTruth[t], truthArea: truthAreas[t] });
      comps[c].matchedTruthId = truthIds[t];
      comps[c].overlapPixels = bestOvForTruth[t];
    } else {
      missed.push(truthIds[t]);
    }
  }
  let fp = 0;
  for (let c = 0; c < nC; c++) {
    const fpThresh = Math.max(3, Math.round(0.05 * comps[c].area));
    if (bestOvForComp[c] < fpThresh) fp++;
  }
  return { matches, tp, fn: nT - tp, fp, missedTruthIds: missed };
}

/** 鲁棒估计 score 的噪声尺度: 采样 |score| 的中位数 / 0.6745(MAD 口径) */
export function robustScoreSigma(score: Float32Array, stride = 8): number {
  const samples: number[] = [];
  for (let i = 0; i < score.length; i += stride) samples.push(Math.abs(score[i]));
  samples.sort((a, b) => a - b);
  const med = samples[Math.floor(samples.length / 2)] ?? 0;
  return med / 0.6745;
}

/** 一键检测: 残差图 -> (自适应)阈值掩膜 -> 形态学 -> CC -> 尺寸过滤 -> 真值匹配 */
export function detectFromMaps(
  maps: { diff: Float32Array; score: Float32Array },
  trial: Trial,
  params: DetectParams,
  timing: { background?: number } = {},
  backend: 'cpu' | 'webgpu' = 'cpu',
): DetectionResult {
  const W = trial.imaging.camW;
  const H = trial.imaging.camH;
  const t0 = performance.now();

  const useAbs = params.thresholdMode === 'absolute';
  const map = useAbs ? maps.diff : maps.score;

  // 噪声自适应阈值: T_eff = max(用户阈值地板, k*σ_robust); 绝对模式下 σ 为亮度域噪声
  let effThreshold = params.threshold;
  let noiseSigmaRel = 0;
  if (params.adaptiveK > 0) {
    noiseSigmaRel = robustScoreSigma(map);
    effThreshold = Math.max(params.threshold, params.adaptiveK * noiseSigmaRel);
  }
  const effParams: DetectParams = { ...params, threshold: effThreshold };

  let mask = useAbs
    ? thresholdMaskAbs(maps.diff, W, H, effParams)
    : thresholdMask(maps.score, null, W, H, effParams);
  const tThr = performance.now();
  mask = morphOpen(mask, W, H, params.morphRadius);
  const tMorph = performance.now();
  let cc = connectedComponents(mask, W, H, map);
  cc = filterComponents(cc, params);
  const tCc = performance.now();

  const mapping = computeMapping(trial.panel, trial.imaging);
  const { label, areas } = rasterizeTruth(trial, W, H, mapping);
  const mo = matchTruth(cc.components, cc.compId, label, areas, trial.defects.map((d) => d.id));

  const detMs = (timing.background ?? 0) + (tThr - t0) + (tCc - tThr);
  return {
    width: W, height: H,
    mask, score: maps.score, background: new Float32Array(0),
    components: cc.components,
    matches: mo.matches,
    truthLabel: label,
    tp: mo.tp, fn: mo.fn, fp: mo.fp,
    missedTruthIds: mo.missedTruthIds,
    timingMs: {
      background: timing.background ?? 0,
      threshold: tThr - t0,
      cc: tCc - tThr,
      total: detMs,
    },
    backend,
    effThreshold,
    noiseSigmaRel,
  };
}

/** 兼容旧调用: 只有相对 score 时走相对模式 */
export function detectFromScore(
  score: Float32Array,
  trial: Trial,
  params: DetectParams,
  timing: { background?: number; threshold?: number; cc?: number } = {},
): DetectionResult {
  return detectFromMaps({ diff: score, score }, trial, params, { background: timing.background ?? 0 });
}
