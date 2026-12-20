const MAX_PIXELS = 8_000_000;
const MAX_OUTPUT = 120 * 1024 * 1024;

// 保留每一页的实际长宽，限制转成位图的分辨率。
async function visitPages(file, { progress, signal }, visit) {
  const { getDocument, GlobalWorkerOptions } = await import('./vendor/pdfjs/pdf.min.mjs');
  const base = new URL('./vendor/pdfjs/', import.meta.url).href;
  GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  const task = getDocument({
    data, useWasm: false, stopAtErrors: true,
    cMapUrl: base + 'cmaps/', standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/', canvasMaxAreaInBytes: MAX_PIXELS * 4
  });
  try {
    const pdf = await task.promise;
    let total = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(n);
      total += await visit(page, page.getViewport({ scale: 1 }));
      page.cleanup();
      if (total > MAX_OUTPUT) throw new Error('转换结果已超过 120 MiB，请分段处理。');
      progress(0.9 * n / pdf.numPages);
    }
    signal.throwIfAborted();
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('PDF 需要密码，请提供未加密的文件。');
    if (error.name === 'InvalidPDFException') throw new Error('无法读取 PDF，请检查文件是否完整。');
    throw error;
  } finally {
    await task.destroy();
  }
}

async function jpeg(canvas, quality) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('页面编码失败，请降低分辨率后重试。');
  return blob;
}

async function renderPage(page, { width, height }, dpi, quality, signal) {
  const scale = Math.min(dpi / 72, Math.sqrt(MAX_PIXELS / (width * height)), 8192 / Math.max(width, height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const task = page.render({ canvas, viewport });
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel);
  try {
    await task.promise;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
  return jpeg(canvas, quality);
}

export async function pdfToWord(file, options) {
  const { Document, Paragraph, ImageRun, Packer } = await import('./vendor/pdf-docx.js');
  const sections = [];
  let lineCount = 0;
  await visitPages(file, options, async (page, size) => {
    // Word 单边最多 22 英寸，超大页面等比放缩。
    const scale = Math.min(1, 22 * 72 / Math.max(size.width, size.height));
    const w = Math.round(size.width * scale * 20);
    const h = Math.round(size.height * scale * 20);
    const pageSize = { width: Math.min(w, h), height: Math.max(w, h), orientation: w > h ? 'landscape' : 'portrait' };
    let text = '';
    if (options.mode === 'text') {
      const { items } = await page.getTextContent();
      for (const item of items) text += item.str + (item.hasEOL ? '\n' : '');
      text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').trim();
    }
    const margin = text ? Math.min(900, Math.floor(Math.min(w, h) / 12)) : 0;
    const properties = { page: { size: pageSize, margin: { top: margin, bottom: margin, left: margin, right: margin } } };
    if (text) {
      const lines = text.split('\n');
      lineCount += lines.length;
      if (lineCount > 50_000) throw new Error('文字超过 5 万行，请分段转换。');
      const children = lines.map(text => new Paragraph({ text, spacing: { after: 0 } }));
      sections.push({ properties, children });
      return text.length * 2;
    }
    // 纯扫描页无可提取文字，用整页图像避免产生空白页。
    const image = await renderPage(page, size, 144, 0.9, options.signal);
    const picture = new ImageRun({
      type: 'jpg', data: await image.arrayBuffer(),
      transformation: { width: w / 15, height: h / 15 },
      floating: { horizontalPosition: { offset: 0 }, verticalPosition: { offset: 0 } }
    });
    // 整页浮动图片的锚点不占行高，避免再次打印时底部溢出到下一页。
    const anchor = new Paragraph({ children: [picture], spacing: { before: 0, after: 0, lineRule: 'exact', line: 0 } });
    sections.push({ properties, children: [anchor] });
    return image.size;
  });
  return Packer.toBlob(new Document({ sections }));
}

// 只解码明确声明为 8 位 RGB、无预测器的像素流，按图像尺寸限制解压长度。
async function rgbBitmap(blob, width, height) {
  const pixels = new ImageData(width, height);
  const reader = blob.stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let i = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (i + value.length > width * height * 3) throw new Error('PDF 图片数据超过标注尺寸。');
      for (const channel of value) {
        const p = i + Math.floor(i / 3);
        pixels.data[p] = channel;
        if (i++ % 3 === 2) pixels.data[p + 1] = 255;
      }
    }
  } finally {
    await reader.cancel();
  }
  if (i !== width * height * 3) throw new Error('PDF 图片数据不完整。');
  return createImageBitmap(pixels);
}

async function compressImages(pdf, { quality, dpi, progress, signal }, PDFName, PDFRawStream) {
  const name = PDFName.of;
  const images = pdf.context.enumerateIndirectObjects().filter(([, obj]) =>
    obj instanceof PDFRawStream && obj.dict.lookup(name('Subtype')) === name('Image'));
  const longest = pdf.getPages().reduce((max, page) => Math.max(max, page.getWidth(), page.getHeight()), 0);
  for (const [index, [ref, image]] of images.entries()) {
    signal.throwIfAborted();
    progress(0.1 + 0.8 * index / images.length);
    const { dict } = image;
    const filter = dict.lookup(name('Filter'));
    if ((filter !== name('DCTDecode') && filter !== name('FlateDecode')) ||
        dict.lookup(name('ColorSpace')) !== name('DeviceRGB') ||
        dict.lookup(name('BitsPerComponent'))?.asNumber() !== 8 ||
        ['Decode', 'Mask', 'SMask', 'ImageMask'].some(key => dict.has(name(key)))) continue;
    const params = dict.lookup(name('DecodeParms'));
    if (params && params.keys?.().length !== 0) continue;
    const width = dict.lookup(name('Width')).asNumber();
    const height = dict.lookup(name('Height')).asNumber();
    if (width < 1 || height < 1 || width * height > MAX_PIXELS * 2 || Math.max(width, height) > 16384) continue;
    const data = new Blob([image.getContents()]);
    const bitmap = filter === name('DCTDecode') ? await createImageBitmap(data) : await rgbBitmap(data, width, height);
    const scale = Math.min(1, longest * dpi / 72 / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const w = canvas.width, h = canvas.height;
    const reduced = await jpeg(canvas, quality);
    if (reduced.size >= data.size) continue;
    dict.set(name('Width'), pdf.context.obj(w));
    dict.set(name('Height'), pdf.context.obj(h));
    dict.set(name('Filter'), name('DCTDecode'));
    dict.delete(name('DecodeParms'));
    pdf.context.assign(ref, PDFRawStream.of(dict, new Uint8Array(await reduced.arrayBuffer())));
  }
}

export async function compressPdf(file, options) {
  const { PDFDocument, PDFName, PDFRawStream } = await import('./vendor/pdf-lib.js');
  const { signal, quality, dpi } = options;
  let pdf;
  if (options.mode === 'image') {
    pdf = await PDFDocument.create();
    await visitPages(file, options, async (page, size) => {
      const image = await renderPage(page, size, dpi, quality, signal);
      const jpg = await pdf.embedJpg(await image.arrayBuffer());
      const { width, height } = size;
      pdf.addPage([width, height]).drawImage(jpg, { width, height });
      return image.size;
    });
  } else {
    try {
      pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, throwOnInvalidObject: true });
    } catch (error) {
      if (error.message.includes('is encrypted')) throw new Error('PDF 已加密，请提供未加密的文件。');
      throw new Error('无法按原结构读取 PDF，请检查文件或改用整页图片模式。', { cause: error });
    }
    await compressImages(pdf, options, PDFName, PDFRawStream);
  }
  signal.throwIfAborted();
  options.progress(0.95);
  const bytes = await pdf.save({ updateFieldAppearances: false });
  return new Blob([bytes], { type: 'application/pdf' });
}
