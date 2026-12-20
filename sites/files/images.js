function canvasFor(width, height, white) {
  if (width > 16384 || height > 16384 || width * height > 32_000_000) {
    throw new Error('图片尺寸过大。请先缩小长边或减少拼接张数，输出长边最多 16384 像素，总像素最多 3200 万。');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器无法创建画布，请尝试更小的图片。');
  ctx.imageSmoothingQuality = 'high';
  if (white) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
  }
  return ctx;
}

async function encode(ctx, type, quality) {
  const result = await new Promise(resolve => ctx.canvas.toBlob(resolve, type, quality));
  ctx.canvas.width = 0;
  if (!result) throw new Error('导出失败，请尝试更小的尺寸。');
  if (result.type !== type) throw new Error('浏览器不支持这种导出格式，请选择 PNG 或 JPEG。');
  return result;
}

export async function processImage(file, { crop, side, format, quality, signal }) {
  const bitmap = await createImageBitmap(file);
  try {
    signal.throwIfAborted();
    const { x, y, w, h } = crop || { x: 0, y: 0, w: bitmap.width, h: bitmap.height };
    if (x + w > bitmap.width || y + h > bitmap.height) throw new Error('裁剪区域超出原图，请检查位置和尺寸。');
    const scale = side ? Math.min(1, side / Math.max(w, h)) : 1;
    const width = Math.max(1, Math.round(w * scale));
    const height = Math.max(1, Math.round(h * scale));
    // 只绘制浏览器解码并应用方向后的像素，不复制原文件的元信息。
    const ctx = canvasFor(width, height, format === 'image/jpeg');
    ctx.drawImage(bitmap, x, y, w, h, 0, 0, width, height);
    return encode(ctx, format, quality);
  } finally {
    bitmap.close();
  }
}

export async function joinImages(items, { axis, gap, format, quality, progress, signal }) {
  const vertical = axis === 'vertical';
  const common = Math.max(...items.map(i => vertical ? i.width : i.height));
  const lengths = items.map(({ width, height }) =>
    Math.max(1, Math.round(common * (vertical ? height / width : width / height))));
  const total = lengths.reduce((a, b) => a + b, 0) + gap * (items.length - 1);
  const ctx = canvasFor(vertical ? common : total, vertical ? total : common, true);
  let offset = 0;
  for (const [i, item] of items.entries()) {
    signal.throwIfAborted();
    const bitmap = await createImageBitmap(item.file);
    if (vertical) ctx.drawImage(bitmap, 0, offset, common, lengths[i]);
    else ctx.drawImage(bitmap, offset, 0, lengths[i], common);
    bitmap.close();
    offset += lengths[i] + gap;
    progress((i + 1) / items.length * 0.9);
  }
  return encode(ctx, format, quality);
}

export async function imagesToPdf(items, { paper, progress, signal }) {
  const { PDFDocument } = await import('./vendor/pdf-lib.js');
  const pdf = await PDFDocument.create();
  let bytes = 0;
  for (const [i, { file, width, height }] of items.entries()) {
    signal.throwIfAborted();
    const blob = await processImage(file, { format: 'image/jpeg', quality: 0.94, signal });
    bytes += blob.size;
    if (bytes > 120 * 1024 * 1024) throw new Error('图片总量过大，请减少张数或先压缩。');
    const image = await pdf.embedJpg(await blob.arrayBuffer());
    const a4 = width > height ? [841.89, 595.28] : [595.28, 841.89];
    const [w, h] = paper === 'a4' ? a4 : [width * 0.75, height * 0.75];
    const scale = Math.min(w / width, h / height);
    pdf.addPage([w, h]).drawImage(image, {
      width: width * scale, height: height * scale,
      x: (w - width * scale) / 2, y: (h - height * scale) / 2
    });
    progress((i + 1) / items.length * 0.95);
  }
  signal.throwIfAborted();
  return new Blob([await pdf.save()], { type: 'application/pdf' });
}
