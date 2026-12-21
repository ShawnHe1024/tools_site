import { processImage } from './images.js';
import { memoryLimit } from './video.js?v=4';

const labels = {
  title: '标题', author: '作者', description: '描述', subject: '主题', keywords: '关键词',
  copyright: '版权', comment: '备注', creator: '创建程序', producer: 'PDF 生成程序',
  latitude: '纬度', longitude: '经度', altitude: '海拔（米）', location: '详细地址或地点',
  city: '城市', province: '省 / 州', country: '国家或地区', countryCode: '国家或地区代码',
  rating: '评分（-1 至 5）', headline: '新闻标题', credit: '署名', source: '来源',
  album: '专辑', genre: '类型', created: '创建时间', modified: '修改时间',
  taken: '拍摄时间', digitized: '数字化时间', make: '设备厂商', model: '设备型号',
  software: '软件', serialNumber: '机身序列号', lensMake: '镜头厂商', lensModel: '镜头型号',
  lensSerialNumber: '镜头序列号', iso: '感光度 ISO', fNumber: '光圈值', exposureTime: '曝光时间（秒）',
  focalLength: '焦距（毫米）', artist: 'EXIF 作者', exifCopyright: 'EXIF 版权', imageDescription: 'EXIF 图片描述',
  lastModifiedBy: '最后修改人', category: '分类', contentStatus: '内容状态',
  company: '公司', manager: '经理', application: '应用程序'
};
const places = ['location', 'city', 'province', 'country', 'countryCode', 'latitude', 'longitude', 'altitude'];
const groups = {
  '地址与 GPS': places,
  '基本信息': ['title', 'author', 'description', 'subject', 'keywords', 'copyright', 'rating', 'comment', 'album', 'genre'],
  '时间与设备': ['taken', 'digitized', 'created', 'modified', 'make', 'model', 'software', 'serialNumber'],
  '镜头与曝光': ['lensMake', 'lensModel', 'lensSerialNumber', 'iso', 'fNumber', 'exposureTime', 'focalLength'],
  '署名与来源': ['artist', 'exifCopyright', 'imageDescription', 'headline', 'credit', 'source'],
  '文档属性': ['creator', 'producer', 'lastModifiedBy', 'company', 'manager', 'application', 'category', 'contentStatus']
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

  const handler = await (image ? import('./metadata-image.js?v=4')
    : video ? import('./metadata-video.js?v=4') : import('./metadata-document.js?v=4'));
  signal.throwIfAborted();
  const meta = await handler.extract(file, { signal });
  const large = video && file.size > memoryLimit;
  if (large && !window.showSaveFilePicker) meta.readOnly = '视频超过 500 MiB，请使用桌面版 Chrome 或 Edge 选择保存位置。';
  if (meta.readOnly) return meta;

  if (ext === 'avif') {
    meta.hint = 'AVIF 将按显示方向转为静态 PNG，再写入新字段或清除原信息。';
  } else if (image) {
    meta.hint = '清除元信息会移除常见 EXIF、GPS、IPTC 和 XMP，保留显示方向和色彩配置。';
  } else if (video) {
    meta.hint = '重新封装视频，字幕、章节、附件和自定义标签可能丢失。清除仅针对容器标签。';
    if (large) meta.hint += '视频超过 500 MiB，操作时请选择新的保存位置。';
  } else {
    meta.hint = (ext === 'pdf' ? '写入 PDF 属性会移除旧 XMP。' : '可修改 Office 核心和扩展属性。') +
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
    if (video && fields && options.removeLocation) {
      fields = { ...fields, location: '', latitude: '', longitude: '', altitude: '' };
    }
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

function showProperties({ file, fields, details, issue }, editable) {
  const entries = [
    ['文件名', file.name], ['文件类型', file.type || '未知'], ['大小', file.size + ' 字节'],
    ['文件修改时间', new Date(file.lastModified).toLocaleString()],
    ...Object.entries(fields).filter(([, value]) => value).map(([key, value]) => [labels[key], value, key]),
    ...Object.entries(details).map(([key, value]) => [key, value, editable?.[key]])
  ];
  $('properties').replaceChildren();
  for (const [key, value, name] of entries) {
    const term = document.createElement('dt');
    term.textContent = key;
    const description = document.createElement('dd');
    description.textContent = typeof value === 'object' ? JSON.stringify(value, null, 2) : value;
    const field = !issue && name && $('fields').elements.namedItem(name);
    if (field) {
      const button = document.createElement('button');
      button.className = 'plain';
      button.textContent = $('inspect').hidden ? '编辑' : '批量编辑';
      button.onclick = () => {
        field.closest('details').open = true;
        (field.disabled ? $('removeLocation') : field).focus();
      };
      description.append(button);
    }
    $('properties').append(term, description);
  }
}

function formValues() {
  return Object.fromEntries(Array.from($('fields').querySelectorAll('[name]'), el => [el.name, el.value]));
}

export function editedFields() {
  const fields = formValues();
  if ($('removeLocation')?.checked || !('latitude' in fields)) return fields;
  for (const key of ['latitude', 'longitude', 'altitude']) {
    const value = fields[key] = fields[key].trim();
    if (value && (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value) || !Number.isFinite(+value))) {
      throw new Error(labels[key] + '请填写十进制数字。');
    }
  }
  if (!!fields.latitude !== !!fields.longitude) throw new Error('纬度和经度需要一起填写。');
  if (Math.abs(fields.latitude) > 90 || Math.abs(fields.longitude) > 180) {
    throw new Error('纬度范围为 -90 到 90，经度范围为 -180 到 180。');
  }
  return fields;
}

function locationSummary(fields) {
  const address = [fields.country || fields.countryCode, fields.province, fields.city, fields.location].filter(Boolean).join(' ');
  const coordinates = fields.latitude && fields.longitude && fields.latitude + ', ' + fields.longitude;
  const altitude = fields.altitude && '海拔 ' + fields.altitude + ' 米';
  return [address || (coordinates && '仅有坐标，未记录文字地址'), coordinates, altitude].filter(Boolean).join(' · ')
    || '未记录位置，可手动填写';
}

export function showMetadata(items) {
  const batch = items.length > 1;
  const keepDraft = batch && !$('batchNote').hidden;
  const draft = keepDraft ? formValues() : {};
  const removing = keepDraft && $('removeLocation')?.checked;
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
  const showReport = i => showProperties(reports[i], items[i].metadata.editable);
  inspect.onchange = () => showReport(inspect.selectedIndex);

  const writable = items.filter((item, i) => !reports[i].issue);
  $('original').open = !batch && !writable.length;
  $('fields').hidden = !writable.length;
  if (!writable.length) {
    showReport(0);
    $('hint').textContent = batch ? '这些文件只能查看或导出原始信息，请检查列表中的提示。' : reports[0].issue;
    return 0;
  }

  $('batchNote').hidden = !batch;
  $('hint').textContent = [...new Set(writable.map(item => item.metadata.hint))].join(' ');
  // 混合格式仅展示每个可写文件都支持的字段，避免跨文件复制原值。
  const common = Object.keys(writable[0].metadata.fields)
    .filter(key => writable.every(item => Object.hasOwn(item.metadata.fields, key)));
  for (const [title, keys] of Object.entries(groups)) {
    const available = keys.filter(key => common.includes(key));
    if (!available.length) continue;
    const section = document.createElement('details');
    section.open = title === '基本信息' || available.some(key => draft[key]) || (keys === places && removing);
    const summary = document.createElement('summary');
    summary.textContent = title;
    section.append(summary);
    const grid = document.createElement('div');
    grid.className = 'edit-grid';
    for (const key of available) {
      const value = batch ? draft[key] || '' : reports[0].fields[key];
      const label = document.createElement('label');
      label.textContent = labels[key];
      const field = document.createElement(key === 'description' || value.includes('\n') ? 'textarea' : 'input');
      field.name = key;
      field.value = value;
      if (['taken', 'digitized', 'created', 'modified'].includes(key)) field.placeholder = 'YYYY-MM-DD HH:mm:ss';
      if (key === 'exposureTime') field.placeholder = '例如 1/125';
      label.append(field);
      grid.append(label);
    }
    section.append(grid);
    $('fields').append(section);
    if (keys === places) {
      const preview = document.createElement('small');
      summary.append(preview);
      const note = document.createElement('p');
      note.textContent = '只读取文件内的地址，不联网查询。南纬、西经填负数。';
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.id = 'removeLocation';
      checkbox.checked = removing;
      label.append(checkbox, '写入时移除地址和 GPS');
      const update = () => {
        for (const field of grid.querySelectorAll('input, textarea')) field.disabled = checkbox.checked;
        preview.textContent = checkbox.checked ? '将移除位置' : batch ? '统一设置或移除位置' : locationSummary(formValues());
      };
      section.oninput = update;
      grid.before(note, label);
      update();
    }
  }
  showReport(0);
  return writable.length;
}

export async function writeBatch(items, fields, { signal, progress, removeLocation }) {
  const changes = fields && Object.fromEntries(Object.entries(fields).filter(([, value]) => value.trim()));
  if (changes && !removeLocation && !Object.keys(changes).length) throw new Error('请至少填写一个要统一写入的字段。');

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
        { signal, removeLocation, progress: n => update(n * 0.8) });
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
