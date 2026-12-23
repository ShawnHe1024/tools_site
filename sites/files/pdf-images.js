const MAX_CANVAS_SIDE = 16384;
const MAX_CANVAS_PIXELS = 32_000_000;
const MAX_PAGE_PIXELS = 16_000_000;
const MAX_OUTPUT = 120 * 1024 * 1024;

const EXT_BY_MIME = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png'
};

export function safeStem(filename) {
  const raw = String(filename || 'document').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim() || 'pdf';
  const encoder = new TextEncoder();
  if (encoder.encode(raw).length <= 160) return raw;
  let out = '';
  for (const ch of raw) {
    if (encoder.encode(out + ch).length > 160) break;
    out += ch;
  }
  return out || 'pdf';
}

export function formatImageEntryName(filename, pageNum, imageIndex, totalPages, format, isWholePage = false) {
  const stem = safeStem(filename);
  const ext = EXT_BY_MIME[format] || 'png';
  const digits = Math.max(1, String(totalPages || pageNum).length);
  const pageText = String(pageNum).padStart(digits, '0');
  if (isWholePage) return `${stem}-p${pageText}.${ext}`;
  return `${stem}-p${pageText}-${String(imageIndex).padStart(2, '0')}.${ext}`;
}

export function parsePageSelection(scope, input, totalPages) {
  if (!Number.isInteger(totalPages) || totalPages < 1) {
    throw new Error('无法识别 PDF 总页数。');
  }
  if (scope !== 'custom') {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const normalized = String(input ?? '')
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[，、；;]/g, ',')
    .replace(/[～~—–－]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .trim();
  if (!normalized) {
    throw new Error(`请输入要提取的页码或范围，如 1 或 1, 3-5（共 ${totalPages} 页）。`);
  }
  const tokens = normalized.split(/[,\s]+/).filter(Boolean);
  if (!tokens.length) {
    throw new Error(`请输入要提取的页码或范围，如 1 或 1, 3-5（共 ${totalPages} 页）。`);
  }
  const selected = new Set();
  for (const token of tokens) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(token);
    if (!match) {
      throw new Error(`页码格式无效：「${token}」，请输入如 2 或 1, 3-5 的正整数。`);
    }
    const start = Number(match[1]);
    const end = match[2] !== undefined ? Number(match[2]) : start;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1) {
      throw new Error(`页码必须从第 1 页开始：「${token}」。`);
    }
    if (start > end) {
      throw new Error(`页码范围顺序有误：「${token}」，起始页不能大于结束页。`);
    }
    if (end > totalPages) {
      const bad = start > totalPages ? start : end;
      throw new Error(`页码 ${bad} 超出文档总页数（共 ${totalPages} 页）。`);
    }
    for (let p = start; p <= end; p++) selected.add(p);
  }
  return [...selected].sort((a, b) => a - b);
}

export function formatPageSelection(pages) {
  const sorted = [...new Set(Array.from(pages || [], Number).filter(n => Number.isInteger(n) && n >= 1))]
    .sort((a, b) => a - b);
  if (!sorted.length) return '';
  const ranges = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i];
    if (current === prev + 1) {
      prev = current;
    } else {
      ranges.push(start === prev ? String(start) : `${start}-${prev}`);
      start = prev = current;
    }
  }
  ranges.push(start === prev ? String(start) : `${start}-${prev}`);
  return ranges.join(', ');
}

export function inspectPageSelection(scope, input, totalPages) {
  if (!Number.isInteger(totalPages) || totalPages < 1) {
    return { pages: new Set(), valid: false, empty: true, error: '无法识别 PDF 总页数。' };
  }
  if (scope !== 'custom') {
    return {
      pages: new Set(Array.from({ length: totalPages }, (_, i) => i + 1)),
      valid: true,
      empty: false,
      error: ''
    };
  }
  const raw = String(input ?? '').trim();
  if (!raw) {
    return { pages: new Set(), valid: false, empty: true, error: '' };
  }
  try {
    const list = parsePageSelection('custom', raw, totalPages);
    return { pages: new Set(list), valid: true, empty: false, error: '' };
  } catch (error) {
    const partial = new Set();
    const tokens = raw
      .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/[，、；;]/g, ',')
      .replace(/[～~—–－]/g, '-')
      .replace(/\s*-\s*/g, '-')
      .split(/[,\s]+/)
      .filter(Boolean);
    for (const token of tokens) {
      const m = /^(\d+)(?:-(\d+))?$/.exec(token);
      if (!m) continue;
      const s = Number(m[1]);
      const e = m[2] !== undefined ? Number(m[2]) : s;
      if (s >= 1 && e >= s && e <= totalPages) {
        for (let p = s; p <= e; p++) partial.add(p);
      }
    }
    return { pages: partial, valid: false, empty: false, error: error.message };
  }
}

export function countOperatorListImages(opList, OPS) {
  const seenIds = new Set();
  let count = 0;
  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat) {
      const objId = args?.[0];
      if (typeof objId === 'string' && !seenIds.has(objId)) {
        seenIds.add(objId);
        count++;
      }
    } else if (fn === OPS.paintInlineImageXObject || fn === OPS.paintInlineImageXObjectGroup) {
      if (args?.[0]) count++;
    }
  }
  return count;
}

// 将 PDF.js 解码出的 1 位灰度、24 位 RGB 或 32 位 RGBA 原始像素转为标准 RGBA 缓冲区。
export function pdfImageToRgba(img, whiteBackground = false) {
  const { width, height, data, kind } = img;
  if (!data || width < 1 || height < 1) throw new Error('PDF 内嵌图片数据为空。');
  const count = width * height;
  const rgba = new Uint8ClampedArray(count * 4);
  if (kind === 1) {
    const rowBytes = (width + 7) >> 3;
    let dst = 0;
    for (let y = 0; y < height; y++) {
      const rowStart = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const byte = data[rowStart + (x >> 3)] ?? 255;
        const v = ((byte >> (7 - (x & 7))) & 1) ? 255 : 0;
        rgba[dst] = v;
        rgba[dst + 1] = v;
        rgba[dst + 2] = v;
        rgba[dst + 3] = 255;
        dst += 4;
      }
    }
    return rgba;
  }
  if (kind === 2 || (!kind && data.length === count * 3)) {
    for (let src = 0, dst = 0; dst < rgba.length; src += 3, dst += 4) {
      rgba[dst] = data[src];
      rgba[dst + 1] = data[src + 1];
      rgba[dst + 2] = data[src + 2];
      rgba[dst + 3] = 255;
    }
    return rgba;
  }
  if (kind === 3 || (!kind && data.length === count * 4)) {
    if (!whiteBackground) {
      rgba.set(data.subarray(0, rgba.length));
      return rgba;
    }
    for (let i = 0; i < rgba.length; i += 4) {
      const a = data[i + 3];
      if (a === 255) {
        rgba[i] = data[i];
        rgba[i + 1] = data[i + 1];
        rgba[i + 2] = data[i + 2];
      } else if (a === 0) {
        rgba[i] = 255;
        rgba[i + 1] = 255;
        rgba[i + 2] = 255;
      } else {
        const inv = 255 - a;
        rgba[i] = Math.round((data[i] * a + 255 * inv) / 255);
        rgba[i + 1] = Math.round((data[i + 1] * a + 255 * inv) / 255);
        rgba[i + 2] = Math.round((data[i + 2] * a + 255 * inv) / 255);
      }
      rgba[i + 3] = 255;
    }
    return rgba;
  }
  throw new Error('暂不支持的 PDF 图片像素格式。');
}

export async function packImagesZip(entries, signal, onProgress) {
  const { Zip, ZipPassThrough } = await import('./vendor/zip.js');
  const parts = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    parts.push(new Blob([chunk]));
  });
  const step = 1024 * 1024;
  for (const [i, { name, blob }] of entries.entries()) {
    signal?.throwIfAborted();
    const item = new ZipPassThrough(name);
    zip.add(item);
    if (!blob.size) {
      item.push(new Uint8Array(0), true);
    } else {
      for (let start = 0; start < blob.size; start += step) {
        signal?.throwIfAborted();
        const bytes = await blob.slice(start, start + step).arrayBuffer();
        signal?.throwIfAborted();
        const end = start + bytes.byteLength;
        item.push(new Uint8Array(bytes), end === blob.size);
      }
    }
    onProgress?.((i + 1) / entries.length);
  }
  zip.end();
  return new Blob(parts, { type: 'application/zip' });
}

async function openPdfTask(file, signal) {
  const pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
  const { getDocument, GlobalWorkerOptions } = pdfjs;
  const base = new URL('./vendor/pdfjs/', import.meta.url).href;
  GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
  const data = await file.arrayBuffer();
  signal?.throwIfAborted();
  const task = getDocument({
    data,
    useWasm: false,
    stopAtErrors: false,
    cMapUrl: base + 'cmaps/',
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
    canvasMaxAreaInBytes: MAX_CANVAS_PIXELS * 4
  });
  const onAbort = () => task.destroy();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const pdf = await task.promise;
    return { pdf, task, OPS: pdfjs.OPS, cleanupAbort: () => signal?.removeEventListener('abort', onAbort) };
  } catch (error) {
    signal?.removeEventListener('abort', onAbort);
    await task.destroy();
    if (signal?.aborted) signal.throwIfAborted();
    if (error?.name === 'PasswordException') throw new Error('PDF 需要密码，请提供未加密的文件。');
    if (error?.name === 'InvalidPDFException') throw new Error('无法读取 PDF，请检查文件是否完整。');
    throw error;
  }
}

export async function getPdfPageCount(file, signal) {
  const { pdf, task, cleanupAbort } = await openPdfTask(file, signal);
  try {
    return pdf.numPages;
  } finally {
    cleanupAbort();
    await task.destroy();
  }
}

export async function openPdfPreview(file, signal) {
  const { pdf, task, OPS, cleanupAbort } = await openPdfTask(file, signal);
  cleanupAbort();
  let destroyed = false;

  return {
    numPages: pdf.numPages,
    async renderPage(pageNum, { maxSide = 280, countImages = true, signal: renderSignal } = {}) {
      if (destroyed) throw new DOMException('Aborted', 'AbortError');
      renderSignal?.throwIfAborted();
      const page = await pdf.getPage(pageNum);
      try {
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(
          maxSide / Math.max(base.width, base.height, 1),
          Math.sqrt(MAX_PAGE_PIXELS / Math.max(base.width * base.height, 1)),
          MAX_CANVAS_SIDE / Math.max(base.width, base.height, 1)
        );
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        const renderTask = page.render({ canvas, viewport });
        const cancel = () => renderTask.cancel();
        renderSignal?.addEventListener('abort', cancel, { once: true });
        try {
          await renderTask.promise;
        } finally {
          renderSignal?.removeEventListener('abort', cancel);
        }
        if (destroyed) {
          canvas.width = canvas.height = 0;
          throw new DOMException('Aborted', 'AbortError');
        }
        renderSignal?.throwIfAborted();
        let imageCount = null;
        if (countImages) {
          const opList = await page.getOperatorList();
          imageCount = countOperatorListImages(opList, OPS);
        }
        let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.82));
        if (!blob) blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        canvas.width = canvas.height = 0;
        if (!blob) throw new Error('页面预览渲染失败。');
        return {
          blob,
          width: Math.round(base.width),
          height: Math.round(base.height),
          imageCount
        };
      } finally {
        page.cleanup();
      }
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      await task.destroy();
    }
  };
}

function resolvePdfObject(page, objId, signal) {
  const pool = objId.startsWith('g_') ? page.commonObjs : page.objs;
  if (pool.has(objId)) return Promise.resolve(pool.get(objId));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    pool.get(objId, data => {
      signal?.removeEventListener('abort', onAbort);
      resolve(data);
    }, error => {
      signal?.removeEventListener('abort', onAbort);
      reject(error);
    });
  });
}

async function encodeCanvas(canvas, format, quality) {
  const q = format === 'image/png' ? undefined : quality;
  const blob = await new Promise(resolve => canvas.toBlob(resolve, format, q));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('图片编码失败，请尝试降低质量或分辨率。');
  if (blob.type !== format) throw new Error('当前浏览器不支持该导出格式，请选择 PNG 或 JPEG。');
  return blob;
}

async function encodeEmbeddedImage(img, format, quality) {
  const srcW = img.width;
  const srcH = img.height;
  const scale = Math.min(
    1,
    MAX_CANVAS_SIDE / Math.max(srcW, srcH),
    Math.sqrt(MAX_CANVAS_PIXELS / (srcW * srcH))
  );
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));
  const white = format === 'image/jpeg';

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器无法创建画布，请缩小页码范围后重试。');
  ctx.imageSmoothingQuality = 'high';

  if (img.bitmap) {
    if (white) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, outW, outH);
    }
    ctx.drawImage(img.bitmap, 0, 0, outW, outH);
  } else {
    const rgba = pdfImageToRgba(img, white);
    const imageData = new ImageData(rgba, srcW, srcH);
    if (outW === srcW && outH === srcH) {
      ctx.putImageData(imageData, 0, 0);
    } else {
      const source = document.createElement('canvas');
      source.width = srcW;
      source.height = srcH;
      source.getContext('2d').putImageData(imageData, 0, 0);
      ctx.drawImage(source, 0, 0, outW, outH);
      source.width = source.height = 0;
    }
  }

  const blob = await encodeCanvas(canvas, format, quality);
  return { blob, width: outW, height: outH };
}

async function renderPageImage(page, dpi, format, quality, signal) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(
    dpi / 72,
    Math.sqrt(MAX_PAGE_PIXELS / (base.width * base.height)),
    MAX_CANVAS_SIDE / Math.max(base.width, base.height)
  );
  const viewport = page.getViewport({ scale });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const task = page.render({ canvas, viewport });
  const cancel = () => task.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await task.promise;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  const blob = await encodeCanvas(canvas, format, quality);
  return { blob, width, height };
}

export async function extractPdfImages(file, options) {
  const {
    signal,
    progress,
    format = 'image/webp',
    quality = 0.8,
    extractMode = 'embedded',
    pageScope = 'all',
    pageRange = '',
    dpi = 150
  } = options;

  const { pdf, task, OPS, cleanupAbort } = await openPdfTask(file, signal);
  try {
    const totalPages = pdf.numPages;
    const pages = parsePageSelection(pageScope, pageRange, totalPages);
    const images = [];
    let totalBytes = 0;

    for (const [idx, pageNum] of pages.entries()) {
      signal?.throwIfAborted();
      progress?.(idx / pages.length * 0.9, `第 ${pageNum} 页（${idx + 1} / ${pages.length}）`);
      const page = await pdf.getPage(pageNum);
      try {
        if (extractMode === 'page') {
          const { blob, width, height } = await renderPageImage(page, dpi, format, quality, signal);
          totalBytes += blob.size;
          if (totalBytes > MAX_OUTPUT) {
            throw new Error('提取结果已超过 120 MiB，请缩小页码范围或调低质量分批处理。');
          }
          images.push({
            name: formatImageEntryName(file.name, pageNum, 1, totalPages, format, true),
            blob,
            page: pageNum,
            index: 1,
            width,
            height
          });
          continue;
        }

        const opList = await page.getOperatorList();
        signal?.throwIfAborted();
        const seenIds = new Set();
        const rawImages = [];

        for (let i = 0; i < opList.fnArray.length; i++) {
          const fn = opList.fnArray[i];
          const args = opList.argsArray[i];
          if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat) {
            const objId = args?.[0];
            if (typeof objId !== 'string' || seenIds.has(objId)) continue;
            seenIds.add(objId);
            const img = await resolvePdfObject(page, objId, signal);
            if (img) rawImages.push(img);
          } else if (fn === OPS.paintInlineImageXObject || fn === OPS.paintInlineImageXObjectGroup) {
            const img = args?.[0];
            if (img) rawImages.push(img);
          }
        }

        let pageImgIndex = 0;
        for (const img of rawImages) {
          signal?.throwIfAborted();
          if (!(img.width >= 1 && img.height >= 1)) continue;
          const { blob, width, height } = await encodeEmbeddedImage(img, format, quality);
          totalBytes += blob.size;
          if (totalBytes > MAX_OUTPUT) {
            throw new Error('提取结果已超过 120 MiB，请缩小页码范围或调低质量分批处理。');
          }
          pageImgIndex++;
          images.push({
            name: formatImageEntryName(file.name, pageNum, pageImgIndex, totalPages, format, false),
            blob,
            page: pageNum,
            index: pageImgIndex,
            width,
            height
          });
        }
      } finally {
        page.cleanup();
      }
    }

    signal?.throwIfAborted();
    if (!images.length) {
      throw new Error('所选页面未检测到内嵌位图（可能为纯文字或矢量图形），可将提取方式切换为「整页转为图片」。');
    }

    const pagesWithImages = new Set(images.map(item => item.page)).size;
    if (images.length === 1) {
      progress?.(1, '已完成');
      return {
        blob: images[0].blob,
        name: images[0].name,
        isZip: false,
        images,
        totalPages,
        selectedPages: pages.length,
        pagesWithImages,
        extractMode
      };
    }

    const zipBlob = await packImagesZip(images, signal, fraction => {
      progress?.(0.9 + fraction * 0.1, '正在打包 ZIP…');
    });
    progress?.(1, '已完成');
    return {
      blob: zipBlob,
      name: `${safeStem(file.name)}-images.zip`,
      isZip: true,
      images,
      totalPages,
      selectedPages: pages.length,
      pagesWithImages,
      extractMode
    };
  } catch (error) {
    if (error?.name === 'PasswordException') throw new Error('PDF 需要密码，请提供未加密的文件。');
    if (error?.name === 'InvalidPDFException') throw new Error('无法读取 PDF，请检查文件是否完整。');
    throw error;
  } finally {
    cleanupAbort();
    await task.destroy();
  }
}
