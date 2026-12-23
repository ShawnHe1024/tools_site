// 纯本地去水印算法核心：
// 1. 局部涂抹/框选修复：形态学外扩消除抗锯齿残影 + Telea 快速行进法 (Fast Marching Method) 等照度线传播 + 内部各向异性平滑 + 边缘羽化融合
// 2. 文档浅色/彩色平铺底纹消除：基于水印取样色与纸张底色的反向解混与深色正文笔画保护

const KNOWN = 0;
const BAND = 1;
const INSIDE = 2;
const INF = 1e9;

export function findMaskBounds(mask, width, height, pad = 0) {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return null;
  return {
    x0: Math.max(0, minX - pad),
    y0: Math.max(0, minY - pad),
    x1: Math.min(width - 1, maxX + pad),
    y1: Math.min(height - 1, maxY + pad)
  };
}

// 使用曼哈顿/欧氏近似距离变换做快速圆形膨胀，覆盖水印边缘 1~3px 的压缩/抗锯齿光晕。
export function dilateMask(mask, width, height, expandPx = 2) {
  const n = width * height;
  const out = new Uint8Array(n);
  if (expandPx <= 0) {
    for (let i = 0; i < n; i++) out[i] = mask[i] ? 255 : 0;
    return out;
  }
  const dist = new Int32Array(n);
  const limit = 1 << 20;
  for (let i = 0; i < n; i++) dist[i] = mask[i] ? 0 : limit;

  // 正向扫描
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      let d = dist[idx];
      if (d === 0) continue;
      if (x > 0 && dist[idx - 1] + 2 < d) d = dist[idx - 1] + 2;
      if (y > 0 && dist[idx - width] + 2 < d) d = dist[idx - width] + 2;
      if (x > 0 && y > 0 && dist[idx - width - 1] + 3 < d) d = dist[idx - width - 1] + 3;
      if (x + 1 < width && y > 0 && dist[idx - width + 1] + 3 < d) d = dist[idx - width + 1] + 3;
      dist[idx] = d;
    }
  }
  // 反向扫描
  const threshold = expandPx * 2;
  for (let y = height - 1; y >= 0; y--) {
    const row = y * width;
    for (let x = width - 1; x >= 0; x--) {
      const idx = row + x;
      let d = dist[idx];
      if (x + 1 < width && dist[idx + 1] + 2 < d) d = dist[idx + 1] + 2;
      if (y + 1 < height && dist[idx + width] + 2 < d) d = dist[idx + width] + 2;
      if (x + 1 < width && y + 1 < height && dist[idx + width + 1] + 3 < d) d = dist[idx + width + 1] + 3;
      if (x > 0 && y + 1 < height && dist[idx + width - 1] + 3 < d) d = dist[idx + width - 1] + 3;
      dist[idx] = d;
      if (d <= threshold) out[idx] = 255;
    }
  }
  return out;
}

class MinHeap {
  constructor(distances) {
    this.d = distances;
    this.heap = [];
    this.pos = new Int32Array(distances.length).fill(-1);
  }
  get size() {
    return this.heap.length;
  }
  pushOrDecrease(idx) {
    const curPos = this.pos[idx];
    if (curPos !== -1) {
      this.#up(curPos);
      return;
    }
    const p = this.heap.length;
    this.heap.push(idx);
    this.pos[idx] = p;
    this.#up(p);
  }
  pop() {
    const top = this.heap[0];
    const last = this.heap.pop();
    this.pos[top] = -1;
    if (this.heap.length > 0) {
      this.heap[0] = last;
      this.pos[last] = 0;
      this.#down(0);
    }
    return top;
  }
  #up(i) {
    const { heap, pos, d } = this;
    const item = heap[i];
    const val = d[item];
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pIdx = heap[parent];
      if (d[pIdx] <= val) break;
      heap[i] = pIdx;
      pos[pIdx] = i;
      i = parent;
    }
    heap[i] = item;
    pos[item] = i;
  }
  #down(i) {
    const { heap, pos, d } = this;
    const len = heap.length;
    const item = heap[i];
    const val = d[item];
    while (true) {
      let left = (i << 1) + 1;
      if (left >= len) break;
      let smallest = left;
      const right = left + 1;
      if (right < len && d[heap[right]] < d[heap[left]]) smallest = right;
      const sIdx = heap[smallest];
      if (val <= d[sIdx]) break;
      heap[i] = sIdx;
      pos[sIdx] = i;
      i = smallest;
    }
    heap[i] = item;
    pos[item] = i;
  }
}

function solveEikonal(x1, y1, x2, y2, w, h, state, T) {
  if (x1 < 0 || x1 >= w || y1 < 0 || y1 >= h) return INF;
  if (x2 < 0 || x2 >= w || y2 < 0 || y2 >= h) return INF;
  const i1 = y1 * w + x1;
  const i2 = y2 * w + x2;
  const s1 = state[i1] === KNOWN;
  const s2 = state[i2] === KNOWN;
  if (s1 && s2) {
    const t1 = T[i1];
    const t2 = T[i2];
    const diff = Math.abs(t1 - t2);
    if (diff >= 1) return Math.min(t1, t2) + 1;
    return 0.5 * (t1 + t2 + Math.sqrt(Math.max(0, 2 - diff * diff)));
  }
  if (s1) return T[i1] + 1;
  if (s2) return T[i2] + 1;
  return INF;
}

// Telea 快速行进图像修复（仅在掩码包围盒 ROI 上运算，大幅降低 4K 大图的耗时与内存占用）。
export function inpaintTelea(rgba, width, height, rawMask, options = {}) {
  const radius = Math.max(2, Math.min(32, Math.round(options.radius || 10)));
  const expandPx = options.expandPx ?? 2;
  const onProgress = options.onProgress;
  const isCancelled = options.isCancelled;

  const pad = radius + expandPx + 6;
  const rawBounds = findMaskBounds(rawMask, width, height, pad);
  const output = new Uint8ClampedArray(rgba);
  if (!rawBounds) return output;

  const rw = rawBounds.x1 - rawBounds.x0 + 1;
  const rh = rawBounds.y1 - rawBounds.y0 + 1;
  const rn = rw * rh;

  // 提取 ROI 原始掩码并做边缘外扩
  const roiRawMask = new Uint8Array(rn);
  for (let y = 0; y < rh; y++) {
    const srcRow = (rawBounds.y0 + y) * width + rawBounds.x0;
    const dstRow = y * rw;
    for (let x = 0; x < rw; x++) {
      roiRawMask[dstRow + x] = rawMask[srcRow + x];
    }
  }
  const mask = dilateMask(roiRawMask, rw, rh, expandPx);

  // 提取 ROI 像素 (Float32 提高多步插值精度)
  const rCh = new Float32Array(rn);
  const gCh = new Float32Array(rn);
  const bCh = new Float32Array(rn);
  const aCh = new Float32Array(rn);
  for (let y = 0; y < rh; y++) {
    const srcBase = ((rawBounds.y0 + y) * width + rawBounds.x0) * 4;
    const dstRow = y * rw;
    for (let x = 0; x < rw; x++) {
      const s = srcBase + x * 4;
      const d = dstRow + x;
      rCh[d] = rgba[s];
      gCh[d] = rgba[s + 1];
      bCh[d] = rgba[s + 2];
      aCh[d] = rgba[s + 3];
    }
  }

  const state = new Uint8Array(rn);
  const T = new Float32Array(rn);
  let totalInside = 0;

  for (let i = 0; i < rn; i++) {
    if (mask[i]) {
      state[i] = INSIDE;
      T[i] = INF;
      totalInside++;
    } else {
      state[i] = KNOWN;
      T[i] = 0;
    }
  }
  if (!totalInside) return output;

  const heap = new MinHeap(T);
  const dirs = [-1, 0, 1, 0, 0, -1, 0, 1];

  // 初始化窄带 (KNOWN 中紧邻 INSIDE 的像素，或者将 INSIDE 的第一层边界放入窄带：
  // 标准 Telea 将紧贴 KNOWN 的外圈 KNOWN 标记为 T=0，紧邻的 INSIDE 像素求解 T=1 放入 BAND)
  for (let y = 0; y < rh; y++) {
    const row = y * rw;
    for (let x = 0; x < rw; x++) {
      const idx = row + x;
      if (state[idx] !== KNOWN) continue;
      for (let k = 0; k < 8; k += 2) {
        const nx = x + dirs[k];
        const ny = y + dirs[k + 1];
        if (nx >= 0 && nx < rw && ny >= 0 && ny < rh) {
          const nIdx = ny * rw + nx;
          if (state[nIdx] === INSIDE) {
            state[idx] = BAND;
            T[idx] = 0;
            heap.pushOrDecrease(idx);
            break;
          }
        }
      }
    }
  }
  // 将 BAND 改回 KNOWN 并把第一层 INSIDE 像素正式推入窄带队列
  const seedKnown = [...heap.heap];
  heap.heap.length = 0;
  heap.pos.fill(-1);
  for (const idx of seedKnown) state[idx] = KNOWN;

  // 预计算圆形邻域偏移表
  const offsets = [];
  const r2Max = radius * radius;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx === 0 && dy === 0) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 <= r2Max) {
        const dist = Math.sqrt(d2);
        offsets.push(dx, dy, dist, 1 / (d2 * dist));
      }
    }
  }

  function inpaintPixel(x, y, idx) {
    // 计算水平集法向 ∇T
    let gradTx = 0;
    if (x > 0 && x + 1 < rw && state[idx - 1] !== INSIDE && state[idx + 1] !== INSIDE) {
      gradTx = (T[idx + 1] - T[idx - 1]) * 0.5;
    } else if (x > 0 && state[idx - 1] !== INSIDE) {
      gradTx = T[idx] - T[idx - 1];
    } else if (x + 1 < rw && state[idx + 1] !== INSIDE) {
      gradTx = T[idx + 1] - T[idx];
    }

    let gradTy = 0;
    if (y > 0 && y + 1 < rh && state[idx - rw] !== INSIDE && state[idx + rw] !== INSIDE) {
      gradTy = (T[idx + rw] - T[idx - rw]) * 0.5;
    } else if (y > 0 && state[idx - rw] !== INSIDE) {
      gradTy = T[idx] - T[idx - rw];
    } else if (y + 1 < rh && state[idx + rw] !== INSIDE) {
      gradTy = T[idx + rw] - T[idx];
    }

    const normT = Math.hypot(gradTx, gradTy);
    if (normT > 1e-6) {
      gradTx /= normT;
      gradTy /= normT;
    }

    let sumW = 0, sumR = 0, sumG = 0, sumB = 0, sumA = 0;
    const tCur = T[idx] < INF ? T[idx] : 1;

    for (let k = 0; k < offsets.length; k += 4) {
      const dx = offsets[k];
      const dy = offsets[k + 1];
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
      const nIdx = ny * rw + nx;
      if (state[nIdx] !== KNOWN) continue;

      const dist = offsets[k + 2];
      const dstW = offsets[k + 3];
      const dirDot = Math.abs((-dx * gradTx + -dy * gradTy) / dist);
      const dirW = Math.max(0.08, dirDot);
      const levW = 1 / (1 + Math.abs(tCur - T[nIdx]));
      const w = dirW * dstW * levW;

      // 局部颜色梯度微投射（受阻尼系数 0.28 约束，延续背景渐变且防止边缘噪点过冲）
      let gxR = 0, gyR = 0, gxG = 0, gyG = 0, gxB = 0, gyB = 0;
      if (nx > 0 && nx + 1 < rw && state[nIdx - 1] === KNOWN && state[nIdx + 1] === KNOWN) {
        gxR = (rCh[nIdx + 1] - rCh[nIdx - 1]) * 0.5;
        gxG = (gCh[nIdx + 1] - gCh[nIdx - 1]) * 0.5;
        gxB = (bCh[nIdx + 1] - bCh[nIdx - 1]) * 0.5;
      }
      if (ny > 0 && ny + 1 < rh && state[nIdx - rw] === KNOWN && state[nIdx + rw] === KNOWN) {
        gyR = (rCh[nIdx + rw] - rCh[nIdx - rw]) * 0.5;
        gyG = (gCh[nIdx + rw] - gCh[nIdx - rw]) * 0.5;
        gyB = (bCh[nIdx + rw] - bCh[nIdx - rw]) * 0.5;
      }

      const damp = 0.28;
      const pr = Math.min(255, Math.max(0, rCh[nIdx] - damp * (gxR * dx + gyR * dy)));
      const pg = Math.min(255, Math.max(0, gCh[nIdx] - damp * (gxG * dx + gyG * dy)));
      const pb = Math.min(255, Math.max(0, bCh[nIdx] - damp * (gxB * dx + gyB * dy)));

      sumR += w * pr;
      sumG += w * pg;
      sumB += w * pb;
      sumA += w * aCh[nIdx];
      sumW += w;
    }

    if (sumW > 0) {
      rCh[idx] = sumR / sumW;
      gCh[idx] = sumG / sumW;
      bCh[idx] = sumB / sumW;
      aCh[idx] = sumA / sumW;
    }
  }

  // 初始化第一圈窄带并插值
  for (const kIdx of seedKnown) {
    const kx = kIdx % rw;
    const ky = (kIdx - kx) / rw;
    for (let d = 0; d < 8; d += 2) {
      const nx = kx + dirs[d];
      const ny = ky + dirs[d + 1];
      if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
      const nIdx = ny * rw + nx;
      if (state[nIdx] === INSIDE) {
        T[nIdx] = Math.min(
          solveEikonal(nx - 1, ny, nx, ny - 1, rw, rh, state, T),
          solveEikonal(nx + 1, ny, nx, ny - 1, rw, rh, state, T),
          solveEikonal(nx - 1, ny, nx, ny + 1, rw, rh, state, T),
          solveEikonal(nx + 1, ny, nx, ny + 1, rw, rh, state, T)
        );
        inpaintPixel(nx, ny, nIdx);
        state[nIdx] = BAND;
        heap.pushOrDecrease(nIdx);
      }
    }
  }

  // 快速行进主循环
  let processed = 0;
  const reportEvery = Math.max(256, totalInside >> 5);
  while (heap.size > 0) {
    const idx = heap.pop();
    state[idx] = KNOWN;
    processed++;
    if (processed % reportEvery === 0) {
      if (isCancelled?.()) return null;
      onProgress?.(Math.min(0.9, processed / totalInside * 0.9));
    }

    const x = idx % rw;
    const y = (idx - x) / rw;
    for (let d = 0; d < 8; d += 2) {
      const nx = x + dirs[d];
      const ny = y + dirs[d + 1];
      if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
      const nIdx = ny * rw + nx;
      if (state[nIdx] !== KNOWN) {
        const nextT = Math.min(
          solveEikonal(nx - 1, ny, nx, ny - 1, rw, rh, state, T),
          solveEikonal(nx + 1, ny, nx, ny - 1, rw, rh, state, T),
          solveEikonal(nx - 1, ny, nx, ny + 1, rw, rh, state, T),
          solveEikonal(nx + 1, ny, nx, ny + 1, rw, rh, state, T)
        );
        if (state[nIdx] === INSIDE) {
          T[nIdx] = nextT;
          inpaintPixel(nx, ny, nIdx);
          state[nIdx] = BAND;
          heap.pushOrDecrease(nIdx);
        } else if (nextT < T[nIdx]) {
          T[nIdx] = nextT;
          heap.pushOrDecrease(nIdx);
        }
      }
    }
  }

  // 针对较宽选区内部做 2 轮保边谐波平滑，消除大块区域向心条纹感
  const tmpR = new Float32Array(rCh);
  const tmpG = new Float32Array(gCh);
  const tmpB = new Float32Array(bCh);
  for (let pass = 0; pass < 2; pass++) {
    const srcR = pass % 2 === 0 ? rCh : tmpR;
    const srcG = pass % 2 === 0 ? gCh : tmpG;
    const srcB = pass % 2 === 0 ? bCh : tmpB;
    const dstR = pass % 2 === 0 ? tmpR : rCh;
    const dstG = pass % 2 === 0 ? tmpG : gCh;
    const dstB = pass % 2 === 0 ? tmpB : bCh;
    for (let y = 1; y + 1 < rh; y++) {
      const row = y * rw;
      for (let x = 1; x + 1 < rw; x++) {
        const i = row + x;
        if (!mask[i] || T[i] < 1.5) {
          dstR[i] = srcR[i];
          dstG[i] = srcG[i];
          dstB[i] = srcB[i];
          continue;
        }
        dstR[i] = srcR[i] * 0.4 + (srcR[i - 1] + srcR[i + 1] + srcR[i - rw] + srcR[i + rw]) * 0.15;
        dstG[i] = srcG[i] * 0.4 + (srcG[i - 1] + srcG[i + 1] + srcG[i - rw] + srcG[i + rw]) * 0.15;
        dstB[i] = srcB[i] * 0.4 + (srcB[i - 1] + srcB[i + 1] + srcB[i - rw] + srcB[i + rw]) * 0.15;
      }
    }
  }

  // 写回原图：外扩过渡带 (T <= 1.2 且不在原始掩码核心) 做柔和羽化混合，确保边界无接缝
  for (let y = 0; y < rh; y++) {
    const dstRowBase = ((rawBounds.y0 + y) * width + rawBounds.x0) * 4;
    const roiRow = y * rw;
    for (let x = 0; x < rw; x++) {
      const idx = roiRow + x;
      if (!mask[idx]) continue;
      const d = dstRowBase + x * 4;
      const blend = roiRawMask[idx] ? 1 : Math.min(1, 0.55 + T[idx] * 0.45);
      const inv = 1 - blend;
      output[d] = Math.round(rCh[idx] * blend + rgba[d] * inv);
      output[d + 1] = Math.round(gCh[idx] * blend + rgba[d + 1] * inv);
      output[d + 2] = Math.round(bCh[idx] * blend + rgba[d + 2] * inv);
      output[d + 3] = Math.round(aCh[idx] * blend + rgba[d + 3] * inv);
    }
  }
  onProgress?.(1);
  return output;
}

// 文档/白底浅色或彩色平铺底纹水印去除：
// targetColor: 取样的水印颜色 [wr, wg, wb]
// paperColor: 文档底色 [pr, pg, pb]（默认白色 [255, 255, 255]）
// tolerance: 颜色容差 (5 ~ 100, 默认 38)
// protectDark: 深色正文保护强度 (0 ~ 100, 默认 55)
export function unmixDocumentWatermark(rgba, {
  targetColor = [200, 200, 200],
  paperColor = [255, 255, 255],
  tolerance = 38,
  protectDark = 55
} = {}) {
  const out = new Uint8ClampedArray(rgba);
  const [wr, wg, wb] = targetColor;
  const [pr, pg, pb] = paperColor;
  const tolDist = Math.max(8, tolerance * 2.2);
  const softSpan = Math.max(12, tolDist * 0.55);

  // 水印相对于纸张底色的向量 v = W - P
  const vx = wr - pr;
  const vy = wg - pg;
  const vz = wb - pb;
  const vLen2 = vx * vx + vy * vy + vz * vz;
  const paperLuma = 0.299 * pr + 0.587 * pg + 0.114 * pb;
  const wmLuma = 0.299 * wr + 0.587 * wg + 0.114 * wb;
  // 深色正文保护阈值：明显比水印色更深的墨迹像素不清除
  const darkCutoff = Math.max(0, Math.min(wmLuma - 18, paperLuma * (1 - (100 - protectDark) / 115) - 25));

  for (let i = 0; i < out.length; i += 4) {
    const a = out[i + 3];
    if (a === 0) continue;
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (protectDark > 0 && luma < darkCutoff) continue;

    // 计算像素到线段 P -> W（纸张底色到水印取样色渐变线）的距离：
    // 因为抗锯齿水印笔画是从纸张色 P 过渡到水印色 W 的不同透明度混合！
    let dist;
    if (vLen2 > 16) {
      let t = ((r - pr) * vx + (g - pg) * vy + (b - pb) * vz) / vLen2;
      t = Math.max(0, Math.min(1.25, t));
      const projR = pr + t * vx;
      const projG = pg + t * vy;
      const projB = pb + t * vz;
      dist = Math.hypot(r - projR, g - projG, b - projB);
    } else {
      dist = Math.hypot(r - wr, g - wg, b - wb);
    }

    if (dist <= tolDist + softSpan) {
      const strength = dist <= tolDist ? 1 : 1 - (dist - tolDist) / softSpan;
      // 若接近深色保护边界则平滑衰减，避免正文笔画边缘锯齿
      let inkKeep = 1;
      if (protectDark > 0 && luma < darkCutoff + 28) {
        inkKeep = Math.max(0, (luma - darkCutoff) / 28);
      }
      const k = strength * inkKeep;
      out[i] = Math.round(r + (pr - r) * k);
      out[i + 1] = Math.round(g + (pg - g) * k);
      out[i + 2] = Math.round(b + (pb - b) * k);
    }
  }
  return out;
}
