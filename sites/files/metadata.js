import { processImage } from './images.js';
import { memoryLimit } from './video.js?v=2';

const labels = {
  title: '标题', author: '作者', description: '描述', subject: '主题', keywords: '关键词',
  copyright: '版权', comment: '备注', creator: '创建程序', producer: 'PDF 生成程序'
};

export async function readMetadata(file, signal) {
  const ext = file.name.split('.').pop().toLowerCase();
  const image = ['jpg', 'jpeg', 'png', 'webp', 'avif'].includes(ext);
  const video = ['mp4', 'm4v', 'mov', 'webm', 'mkv'].includes(ext);
  if (!image && !video && !['pdf', 'docx', 'xlsx', 'pptx'].includes(ext)) {
    return { readOnly: '此格式仅支持提取文件基本属性，无法更改文件内的元信息。' };
  }
  const limit = image ? 50 : ext === 'pdf' ? 100 : 30;
  if (!video && file.size > limit * 1048576) {
    return { readOnly: '文件超过 ' + limit + ' MiB，仅提取基本属性。' };
  }

  const handler = await (image ? import('./metadata-image.js')
    : video ? import('./metadata-video.js?v=2') : import('./metadata-document.js?v=2'));
  signal.throwIfAborted();
  const meta = await handler.extract(file, { signal });
  const large = video && file.size > memoryLimit;
  if (large && !window.showSaveFilePicker) meta.readOnly = '视频超过 500 MiB，请使用桌面版 Chrome 或 Edge 选择保存位置。';
  if (meta.readOnly) return meta;

  if (ext === 'avif') {
    meta.hint = 'AVIF 将按显示方向转为静态 PNG，再写入新字段或清除原信息。';
  } else if (image) {
    meta.hint = '设置仅修改 XMP 字段，原 EXIF 和定位等可能保留。清除会移除这些信息，保留显示方向和色彩配置。';
  } else if (video) {
    meta.hint = '重新封装视频，字幕、章节、附件和自定义标签可能丢失。清除仅针对容器标签。';
    if (large) meta.hint += '视频超过 500 MiB，操作时请选择新的保存位置。';
  } else {
    meta.hint = (ext === 'pdf' ? '写入 PDF 属性会移除旧 XMP。' : '设置仅修改文档核心属性。') +
      '清除只处理文档属性，正文、批注、修订和嵌入的文件仍会保留。';
  }
  meta.name = (strip, index) => {
    const suffix = '.' + (ext === 'avif' ? 'png' : ext);
    if (strip) return (index ? 'clean-' + index : 'clean') + suffix;
    const stem = file.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
    const name = (index ? index + '-' : '') + stem + '-metadata' + suffix;
    // 加入序号后仍须能解压到常见文件系统。
    if (new TextEncoder().encode(name).length > 255) return (index ? 'metadata-' + index : 'metadata') + suffix;
    return name;
  };
  meta.write = async (fields, options) => {
    if (ext !== 'avif') return handler.write(file, fields, options);
    const png = await processImage(file, { ...options, format: 'image/png' });
    options.signal.throwIfAborted();
    return fields ? handler.write(new File([png], 'image.png', { type: png.type }), fields, options) : png;
  };
  return meta;
}

const $ = id => document.getElementById(id);

export function skipReason({ file, metadata }) {
  if (metadata.readOnly) return metadata.readOnly;
  if (file.size > memoryLimit) return '视频超过 500 MiB，请单独处理。';
}

function showProperties({ file, fields, details }) {
  const entries = [
    ['文件名', file.name], ['文件类型', file.type || '未知'], ['大小', file.size + ' 字节'],
    ['最后修改', new Date(file.lastModified).toLocaleString()],
    ...Object.entries(fields).filter(([, value]) => value).map(([key, value]) => [labels[key], value]),
    ...Object.entries(details)
  ];
  $('properties').replaceChildren();
  for (const [key, value] of entries) {
    const term = document.createElement('dt');
    term.textContent = key;
    const description = document.createElement('dd');
    description.textContent = typeof value === 'object' ? JSON.stringify(value, null, 2) : value;
    $('properties').append(term, description);
  }
}

export function editedFields() {
  return Object.fromEntries(Array.from($('fields').elements, el => [el.name, el.value]));
}

export function showMetadata(items) {
  const batch = items.length > 1;
  const draft = batch && !$('batchNote').hidden ? editedFields() : {};
  if ($('report').href) URL.revokeObjectURL($('report').href);
  $('report').removeAttribute('href');
  $('properties').replaceChildren();
  $('fields').replaceChildren();
  $('batchNote').hidden = true;
  $('metadataPanel').hidden = !items.length;
  const inspect = $('inspect');
  inspect.replaceChildren();
  inspect.onchange = null;
  inspect.hidden = !batch;
  if (!items.length) return 0;

  const reports = items.map(({ file, metadata }, i) => {
    if (batch) inspect.add(new Option((i + 1) + '. ' + file.name));
    return {
      file: { name: file.name, type: file.type, size: file.size, lastModified: new Date(file.lastModified).toISOString() },
      fields: metadata.fields || {}, details: metadata.details || {},
      issue: batch ? skipReason(items[i]) : metadata.readOnly || undefined
    };
  });
  const json = JSON.stringify(batch ? reports : reports[0], null, 2);
  $('report').href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  $('report').download = batch ? 'metadata.json' : items[0].file.name + '.metadata.json';
  inspect.onchange = () => showProperties(reports[inspect.selectedIndex]);
  showProperties(reports[0]);

  const writable = items.filter((item, i) => !reports[i].issue);
  $('original').open = !batch && !writable.length;
  $('fields').hidden = !writable.length;
  if (!writable.length) {
    $('hint').textContent = batch ? '这些文件只能查看或导出原始信息，请检查列表中的提示。' : reports[0].issue;
    return 0;
  }

  $('batchNote').hidden = !batch;
  $('hint').textContent = [...new Set(writable.map(item => item.metadata.hint))].join(' ');
  // 混合格式仅展示每个可写文件都支持的字段，避免跨文件复制原值。
  const common = Object.keys(writable[0].metadata.fields)
    .filter(key => writable.every(item => Object.hasOwn(item.metadata.fields, key)));
  for (const key of common) {
    const value = batch ? draft[key] || '' : reports[0].fields[key];
    const label = document.createElement('label');
    label.textContent = labels[key];
    const field = document.createElement(key === 'description' || value.includes('\n') ? 'textarea' : 'input');
    field.name = key;
    field.value = value;
    label.append(field);
    $('fields').append(label);
  }
  return writable.length;
}

export async function writeBatch(items, fields, { signal, progress }) {
  const changes = fields && Object.fromEntries(Object.entries(fields).filter(([, value]) => value.trim()));
  if (changes && !Object.keys(changes).length) throw new Error('请至少填写一个要统一写入的字段。');

  const { Zip, ZipPassThrough } = await import('./vendor/zip.js');
  const parts = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    parts.push(new Blob([chunk]));
  });
  const skipped = [];
  const count = items.length;
  for (const [i, item] of items.entries()) {
    signal.throwIfAborted();
    const { file, metadata } = item;
    const reason = skipReason(item);
    const label = (i + 1) + '. ' + file.name;
    if (reason) {
      skipped.push(label + ' · ' + reason);
      continue;
    }
    const update = fraction => progress((i + fraction) / count, label);
    update(0);
    let blob;
    try {
      blob = await metadata.write(changes && { ...metadata.fields, ...changes },
        { signal, progress: n => update(n * 0.8) });
    } catch (error) {
      signal.throwIfAborted();
      skipped.push(label + ' · ' + error.message);
      continue;
    }

    const index = String(i + 1).padStart(3, '0');
    const entry = new ZipPassThrough(metadata.name(!changes, index));
    zip.add(entry);
    // 按块计算校验值并封装，避免同时把整批文件读入 JS 内存。
    const step = 1024 * 1024;
    for (let start = 0; start < blob.size; start += step) {
      signal.throwIfAborted();
      const bytes = await blob.slice(start, start + step).arrayBuffer();
      signal.throwIfAborted();
      const end = start + bytes.byteLength;
      entry.push(new Uint8Array(bytes), end === blob.size);
      update(0.8 + 0.2 * end / blob.size);
    }
  }
  if (skipped.length === count) return { skipped };
  zip.end();
  return { blob: new Blob(parts, { type: 'application/zip' }), skipped };
}
