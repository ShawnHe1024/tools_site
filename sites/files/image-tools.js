import { packImagesZip, safeStem } from './pdf-images.js?v=7';
import { inpaintTelea, unmixDocumentWatermark } from './dewatermark-core.js?v=7';

const MAX_SIDE = 16384;
const MAX_PIXELS = 32_000_000;
const EXT_BY_MIME = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png'
};

// 二面体群 D4 屏幕空间变换合成：
// 状态 { quadrant: 0..3 (顺时针 90° 倍数), flipX: boolean (屏幕水平镜像) }
// 确保用户无论以何种顺序点击左转/右转/180°/水平翻转/垂直翻转，都严格按当前屏幕视觉方向生效。
export function applyDihedralAction(state, action) {
  let q = ((state?.quadrant || 0) % 4 + 4) % 4;
  let fx = !!state?.flipX;
  switch (action) {
    case 'cw':
      q = fx ? (q + 3) % 4 : (q + 1) % 4;
      break;
    case 'ccw':
      q = fx ? (q + 1) % 4 : (q + 3) % 4;
      break;
    case '180':
      q = (q + 2) % 4;
      break;
    case 'flipX':
      fx = !fx;
      break;
    case 'flipY':
      fx = !fx;
      q = (q + 2) % 4;
      break;
    case 'reset':
      q = 0;
      fx = false;
      break;
  }
  return { quadrant: q, flipX: fx };
}

// 计算矩形 (w, h) 旋转 angleRad 弧度后，保持原长宽比的最大内接轴对齐矩形尺寸（用于自由角度纠偏自动裁边）。
export function maxInscribedRotatedRect(width, height, angleRad) {
  if (width <= 0 || height <= 0) return { width: 1, height: 1 };
  let a = Math.abs(angleRad) % Math.PI;
  if (a > Math.PI / 2) a = Math.PI - a;
  if (a < 1e-6) return { width: Math.round(width), height: Math.round(height) };

  const sinA = Math.sin(a);
  const cosA = Math.cos(a);
  const longSide = Math.max(width, height);
  const shortSide = Math.min(width, height);

  let wr, hr;
  if (shortSide <= 2 * sinA * cosA * longSide || Math.abs(cosA * cosA - sinA * sinA) < 1e-6) {
    const x = 0.5 * shortSide;
    if (width >= height) {
      wr = x / sinA;
      hr = x / cosA;
    } else {
      wr = x / cosA;
      hr = x / sinA;
    }
  } else {
    const cos2A = cosA * cosA - sinA * sinA;
    wr = (width * cosA - height * sinA) / cos2A;
    hr = (height * cosA - width * sinA) / cos2A;
  }
  return {
    width: Math.max(1, Math.floor(wr)),
    height: Math.max(1, Math.floor(hr))
  };
}

export function computeRotatedDimensions(srcW, srcH, { quadrant = 0, fineDeg = 0, edgeMode = 'crop' } = {}) {
  const q = ((quadrant % 4) + 4) % 4;
  const baseW = q % 2 ? srcH : srcW;
  const baseH = q % 2 ? srcW : srcH;
  const rad = (Number(fineDeg) || 0) * Math.PI / 180;
  if (Math.abs(rad) < 1e-6) {
    return { width: baseW, height: baseH, baseW, baseH, rad: 0 };
  }
  if (edgeMode === 'crop') {
    const inscribed = maxInscribedRotatedRect(baseW, baseH, rad);
    return { width: inscribed.width, height: inscribed.height, baseW, baseH, rad };
  }
  const absSin = Math.abs(Math.sin(rad));
  const absCos = Math.abs(Math.cos(rad));
  return {
    width: Math.max(1, Math.ceil(baseW * absCos + baseH * absSin)),
    height: Math.max(1, Math.ceil(baseW * absSin + baseH * absCos)),
    baseW,
    baseH,
    rad
  };
}

function createCheckedCanvas(width, height) {
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new Error('输出图片尺寸超出浏览器画布限制（长边最多 16384 像素，总像素最多 3200 万）。');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器无法创建画布，请尝试更小的图片。');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

async function encodeCanvas(canvas, format, quality) {
  const q = format === 'image/png' ? undefined : quality;
  const blob = await new Promise(resolve => canvas.toBlob(resolve, format, q));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('图片导出失败，请尝试更小的尺寸。');
  if (blob.type !== format) throw new Error('当前浏览器不支持该导出格式，请选择 PNG 或 JPEG。');
  return blob;
}

export function renderRotatedToCanvas(source, srcW, srcH, transform, format, targetCanvas = null, maxPreviewSide = 0) {
  const { quadrant = 0, flipX = false, fineDeg = 0, edgeMode = 'crop' } = transform;
  const dims = computeRotatedDimensions(srcW, srcH, { quadrant, fineDeg, edgeMode });
  const scale = maxPreviewSide > 0 ? Math.min(1, maxPreviewSide / Math.max(dims.width, dims.height, 1)) : 1;
  const outW = Math.max(1, Math.round(dims.width * scale));
  const outH = Math.max(1, Math.round(dims.height * scale));

  let canvas = targetCanvas;
  let ctx;
  if (canvas) {
    canvas.width = outW;
    canvas.height = outH;
    ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  } else {
    ({ canvas, ctx } = createCheckedCanvas(outW, outH));
  }

  const fill = format === 'image/jpeg'
    ? (edgeMode === 'black' ? '#000000' : '#ffffff')
    : edgeMode === 'white' ? '#ffffff'
    : edgeMode === 'black' ? '#000000'
    : null;

  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, outW, outH);
  } else {
    ctx.clearRect(0, 0, outW, outH);
  }

  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  if (dims.rad) ctx.rotate(dims.rad);
  if (flipX) ctx.scale(-1, 1);
  if (quadrant) ctx.rotate(((quadrant % 4) + 4) % 4 * Math.PI / 2);
  ctx.drawImage(source, -srcW * scale / 2, -srcH * scale / 2, srcW * scale, srcH * scale);
  ctx.restore();
  return { canvas, width: dims.width, height: dims.height };
}

export async function processRotateBatch(items, { transform, format, quality, progress, signal }) {
  const ext = EXT_BY_MIME[format] || 'png';
  if (items.length === 1) {
    const bitmap = await createImageBitmap(items[0].file);
    try {
      signal?.throwIfAborted();
      const { canvas } = renderRotatedToCanvas(bitmap, bitmap.width, bitmap.height, transform, format);
      const blob = await encodeCanvas(canvas, format, quality);
      progress?.(1);
      return {
        blob,
        name: `${safeStem(items[0].file.name)}-rotate.${ext}`,
        isZip: false
      };
    } finally {
      bitmap.close();
    }
  }

  const entries = [];
  const digits = String(items.length).length;
  for (const [i, item] of items.entries()) {
    signal?.throwIfAborted();
    progress?.(i / items.length * 0.9, `${i + 1} / ${items.length} · ${item.file.name}`);
    const bitmap = await createImageBitmap(item.file);
    try {
      signal?.throwIfAborted();
      const { canvas, width, height } = renderRotatedToCanvas(bitmap, bitmap.width, bitmap.height, transform, format);
      const blob = await encodeCanvas(canvas, format, quality);
      const seq = String(i + 1).padStart(Math.max(2, digits), '0');
      entries.push({
        name: `${seq}-${safeStem(item.file.name)}-rotate.${ext}`,
        blob,
        page: i + 1,
        index: 1,
        width,
        height,
        label: `${i + 1}. ${item.file.name}`
      });
    } finally {
      bitmap.close();
    }
  }
  const zipBlob = await packImagesZip(entries, signal, p => progress?.(0.9 + p * 0.1, '正在打包 ZIP…'));
  progress?.(1);
  return {
    blob: zipBlob,
    name: 'rotated-images.zip',
    isZip: true,
    images: entries
  };
}

// 9 宫格单处水印预设归一化中心点坐标
export const WATERMARK_PRESETS = {
  'br': [0.86, 0.88],
  'bl': [0.14, 0.88],
  'tr': [0.86, 0.12],
  'tl': [0.14, 0.12],
  'c':  [0.50, 0.50],
  'bc': [0.50, 0.88],
  'tc': [0.50, 0.12],
  'lc': [0.14, 0.50],
  'rc': [0.86, 0.50]
};

const FONT_FAMILIES = {
  sans: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif',
  serif: 'Georgia, "Songti SC", "SimSun", serif',
  mono: 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace'
};

export function drawWatermarkOverlay(ctx, width, height, config, logoSource = null) {
  const {
    wmType = 'text',
    text = '',
    color = '#ffffff',
    font = 'sans',
    shadow = 'shadow',
    sizePct = 4.5,
    opacity = 0.35,
    angleDeg = -30,
    layout = 'tile',
    gapFactor = 2.2,
    normX = 0.86,
    normY = 0.88
  } = config;

  if (wmType === 'image') {
    if (!logoSource) return null;
  } else if (!String(text || '').trim()) {
    return null;
  }

  ctx.save();
  ctx.globalAlpha = Math.max(0.02, Math.min(1, opacity));

  let stampW = 0;
  let stampH = 0;
  let drawStamp;

  if (wmType === 'image' && logoSource) {
    const lw = logoSource.width || logoSource.naturalWidth || 1;
    const lh = logoSource.height || logoSource.naturalHeight || 1;
    stampW = Math.max(12, Math.round(width * (sizePct / 100)));
    stampH = Math.max(12, Math.round(stampW * (lh / lw)));
    drawStamp = () => {
      ctx.drawImage(logoSource, -stampW / 2, -stampH / 2, stampW, stampH);
    };
  } else {
    const lines = String(text).split(/\r?\n/).filter((line, idx, arr) => line.length > 0 || arr.length > 1);
    const refSide = Math.min(width, height);
    const fontSize = Math.max(10, Math.round(refSide * (sizePct / 100)));
    const lineHeight = Math.round(fontSize * 1.28);
    ctx.font = `600 ${fontSize}px ${FONT_FAMILIES[font] || FONT_FAMILIES.sans}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    let maxLineW = 0;
    for (const line of lines) {
      const m = ctx.measureText(line).width;
      if (m > maxLineW) maxLineW = m;
    }
    stampW = Math.ceil(maxLineW);
    stampH = Math.ceil(lines.length * lineHeight);

    drawStamp = () => {
      const startY = -((lines.length - 1) * lineHeight) / 2;
      if (shadow === 'shadow') {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = Math.max(2, fontSize * 0.14);
        ctx.shadowOffsetX = Math.max(1, fontSize * 0.04);
        ctx.shadowOffsetY = Math.max(1, fontSize * 0.04);
      } else {
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
      }
      if (shadow === 'stroke-dark' || shadow === 'stroke-light') {
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(2, fontSize * 0.12);
        ctx.strokeStyle = shadow === 'stroke-dark' ? 'rgba(0, 0, 0, 0.72)' : 'rgba(255, 255, 255, 0.82)';
        for (let i = 0; i < lines.length; i++) {
          ctx.strokeText(lines[i], 0, startY + i * lineHeight);
        }
      }
      ctx.fillStyle = color;
      for (let i = 0; i < lines.length; i++) {
        ctx.fillText(lines[i], 0, startY + i * lineHeight);
      }
    };
  }

  const rad = (Number(angleDeg) || 0) * Math.PI / 180;

  if (layout === 'single') {
    // 保证水印中心可自由移动，同时预留合理夹紧范围
    const cx = Math.max(0.02, Math.min(0.98, normX)) * width;
    const cy = Math.max(0.02, Math.min(0.98, normY)) * height;
    ctx.translate(cx, cy);
    if (rad) ctx.rotate(rad);
    drawStamp();
    ctx.restore();
    return { cx, cy, stampW, stampH };
  }

  // 全图交错平铺：在旋转后的坐标系覆盖整个外接对角圆，确保任意旋转角度四角无遗漏
  const diag = Math.hypot(width, height);
  const stepX = Math.max(36, Math.round((stampW + Math.min(width, height) * 0.04) * gapFactor));
  const stepY = Math.max(36, Math.round((stampH + Math.min(width, height) * 0.05) * gapFactor));
  const cols = Math.min(60, Math.ceil(diag / stepX) + 1);
  const rows = Math.min(60, Math.ceil(diag / stepY) + 1);

  ctx.translate(width / 2, height / 2);
  if (rad) ctx.rotate(rad);
  for (let r = -rows; r <= rows; r++) {
    const rowOffset = (r & 1) ? stepX * 0.5 : 0;
    const y = r * stepY;
    for (let c = -cols; c <= cols; c++) {
      const x = c * stepX + rowOffset;
      ctx.save();
      ctx.translate(x, y);
      drawStamp();
      ctx.restore();
    }
  }
  ctx.restore();
  return { stampW, stampH };
}

export async function processWatermarkBatch(items, { wmConfig, logoBitmap, format, quality, progress, signal }) {
  if (wmConfig.wmType === 'image' && !logoBitmap) {
    throw new Error('请先选择一张水印图片（Logo）。');
  }
  if (wmConfig.wmType === 'text' && !String(wmConfig.text || '').trim()) {
    throw new Error('请输入要添加的水印文字。');
  }
  const ext = EXT_BY_MIME[format] || 'png';
  const white = format === 'image/jpeg';

  if (items.length === 1) {
    const bitmap = await createImageBitmap(items[0].file);
    try {
      signal?.throwIfAborted();
      const { canvas, ctx } = createCheckedCanvas(bitmap.width, bitmap.height);
      if (white) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(bitmap, 0, 0);
      drawWatermarkOverlay(ctx, canvas.width, canvas.height, wmConfig, logoBitmap);
      const blob = await encodeCanvas(canvas, format, quality);
      progress?.(1);
      return {
        blob,
        name: `${safeStem(items[0].file.name)}-watermark.${ext}`,
        isZip: false
      };
    } finally {
      bitmap.close();
    }
  }

  const entries = [];
  const digits = String(items.length).length;
  for (const [i, item] of items.entries()) {
    signal?.throwIfAborted();
    progress?.(i / items.length * 0.9, `${i + 1} / ${items.length} · ${item.file.name}`);
    const bitmap = await createImageBitmap(item.file);
    try {
      signal?.throwIfAborted();
      const { canvas, ctx } = createCheckedCanvas(bitmap.width, bitmap.height);
      if (white) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(bitmap, 0, 0);
      drawWatermarkOverlay(ctx, canvas.width, canvas.height, wmConfig, logoBitmap);
      const blob = await encodeCanvas(canvas, format, quality);
      const seq = String(i + 1).padStart(Math.max(2, digits), '0');
      entries.push({
        name: `${seq}-${safeStem(item.file.name)}-watermark.${ext}`,
        blob,
        page: i + 1,
        index: 1,
        width: bitmap.width,
        height: bitmap.height,
        label: `${i + 1}. ${item.file.name}`
      });
    } finally {
      bitmap.close();
    }
  }

  const zipBlob = await packImagesZip(entries, signal, p => progress?.(0.9 + p * 0.1, '正在打包 ZIP…'));
  progress?.(1);
  return {
    blob: zipBlob,
    name: 'watermarked-images.zip',
    isZip: true,
    images: entries
  };
}

export function hexToRgbTuple(hex) {
  const clean = String(hex || '#ffffff').replace(/^#/, '');
  const n = Number.parseInt(clean.length === 3
    ? clean.split('').map(c => c + c).join('')
    : clean, 16);
  if (!Number.isFinite(n)) return [255, 255, 255];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbTupleToHex([r, g, b]) {
  return '#' + [r, g, b]
    .map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
    .join('');
}

export async function runDewatermarkWorker(payload, { signal, progress }) {
  signal?.throwIfAborted();
  const rgbaBackup = new Uint8ClampedArray(payload.rgbaBuffer.slice(0));
  const maskBackup = payload.maskBuffer ? new Uint8Array(payload.maskBuffer.slice(0)) : null;

  let worker;
  try {
    worker = new Worker(new URL('./dewatermark-worker.js?v=7', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }

  if (worker) {
    const cancel = () => worker.postMessage({ type: 'cancel' });
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const buffer = await new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => {
          if (data.type === 'done') resolve(data.buffer);
          else if (data.type === 'error') reject(new Error(data.message));
          else if (data.type === 'progress') progress?.(data.fraction);
        };
        worker.onerror = () => reject(Object.assign(new Error('WORKER_LOAD_FAILED'), { workerLoadFailed: true }));
        const transfers = [payload.rgbaBuffer];
        if (payload.maskBuffer) transfers.push(payload.maskBuffer);
        worker.postMessage(payload, transfers);
      });
      signal?.throwIfAborted();
      return new Uint8ClampedArray(buffer);
    } catch (error) {
      if (!error?.workerLoadFailed) throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
      worker.terminate();
    }
  }

  // 离线断网或受限 WebView 无法按需拉取 Worker 脚本时，自动回退到已加载的算法核心完成处理
  await new Promise(resolve => setTimeout(resolve, 0));
  signal?.throwIfAborted();
  if (payload.type === 'inpaint') {
    const out = inpaintTelea(rgbaBackup, payload.width, payload.height, maskBackup, {
      radius: payload.radius,
      expandPx: payload.expandPx,
      isCancelled: () => signal?.aborted,
      onProgress: progress
    });
    signal?.throwIfAborted();
    return out;
  }
  return unmixDocumentWatermark(rgbaBackup, payload.options);
}

export async function encodeRgbaImage(rgba, width, height, format, quality) {
  const { canvas, ctx } = createCheckedCanvas(width, height);
  const imageData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  if (format === 'image/jpeg') {
    const tmp = document.createElement('canvas');
    tmp.width = width;
    tmp.height = height;
    tmp.getContext('2d').putImageData(imageData, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(tmp, 0, 0);
    tmp.width = tmp.height = 0;
  } else {
    ctx.putImageData(imageData, 0, 0);
  }
  return encodeCanvas(canvas, format, quality);
}

export function previewUnmixOnCanvas(sourceImageData, targetCanvas, options) {
  const out = unmixDocumentWatermark(sourceImageData.data, options);
  targetCanvas.width = sourceImageData.width;
  targetCanvas.height = sourceImageData.height;
  targetCanvas.getContext('2d').putImageData(new ImageData(out, sourceImageData.width, sourceImageData.height), 0, 0);
}
