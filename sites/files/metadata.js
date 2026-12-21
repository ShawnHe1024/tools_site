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
  meta.name = strip => (strip ? 'clean' : file.name.replace(/\.[^.]+$/, '') + '-metadata') +
    '.' + (ext === 'avif' ? 'png' : ext);
  meta.write = async (fields, options) => {
    if (ext !== 'avif') return handler.write(file, fields, options);
    const png = await processImage(file, { ...options, format: 'image/png' });
    options.signal.throwIfAborted();
    return fields ? handler.write(new File([png], 'image.png', { type: png.type }), fields, options) : png;
  };
  return meta;
}

const $ = id => document.getElementById(id);

export function showMetadata(item) {
  if ($('report').href) URL.revokeObjectURL($('report').href);
  $('report').removeAttribute('href');
  $('properties').replaceChildren();
  $('fields').replaceChildren();
  $('metadataPanel').hidden = !item;
  if (!item) return;

  const { file, metadata: { fields = {}, details = {}, readOnly, hint } } = item;
  const info = {
    name: file.name, type: file.type, size: file.size, lastModified: new Date(file.lastModified).toISOString()
  };
  const json = JSON.stringify({ file: info, fields, details }, null, 2);
  $('report').href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  $('report').download = file.name + '.metadata.json';
  $('original').open = !!readOnly;
  $('hint').textContent = readOnly || hint;

  const entries = [
    ['文件名', info.name], ['文件类型', info.type || '未知'], ['大小', info.size + ' 字节'],
    ['最后修改', new Date(file.lastModified).toLocaleString()],
    ...Object.entries(fields).filter(([, value]) => value).map(([key, value]) => [labels[key], value]),
    ...Object.entries(details)
  ];
  for (const [key, value] of entries) {
    const term = document.createElement('dt');
    term.textContent = key;
    const description = document.createElement('dd');
    description.textContent = typeof value === 'object' ? JSON.stringify(value, null, 2) : value;
    $('properties').append(term, description);
  }
  $('fields').hidden = !!readOnly;
  if (readOnly) return;
  for (const [key, value] of Object.entries(fields)) {
    const label = document.createElement('label');
    label.textContent = labels[key];
    const field = document.createElement(key === 'description' || value.includes('\n') ? 'textarea' : 'input');
    field.name = key;
    field.value = value;
    label.append(field);
    $('fields').append(label);
  }
}
