import { load } from './vendor/exifreader.js';
import { editExif } from './metadata-exif.js?v=4';

const encoder = new TextEncoder();
const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const namespaces = {
  dc: 'http://purl.org/dc/elements/1.1/',
  photoshop: 'http://ns.adobe.com/photoshop/1.0/',
  Iptc4xmpCore: 'http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/',
  xmp: 'http://ns.adobe.com/xap/1.0/'
};
// XMP 属性名、列表类型、旧 IPTC 数据集名称。
const properties = {
  title: ['dc:title', 'Alt', 'Object Name'], author: ['dc:creator', 'Seq', 'By-line'],
  description: ['dc:description', 'Alt', 'Caption/Abstract'], keywords: ['dc:subject', 'Bag', 'Keywords'],
  copyright: ['dc:rights', 'Alt', 'Copyright Notice'], rating: ['xmp:Rating'],
  headline: ['photoshop:Headline', null, 'Headline'], credit: ['photoshop:Credit', null, 'Credit'],
  source: ['photoshop:Source', null, 'Source'], location: ['Iptc4xmpCore:Location', null, 'Sub-location'],
  city: ['photoshop:City', null, 'City'], province: ['photoshop:State', null, 'Province/State'],
  country: ['photoshop:Country', null, 'Country/Primary Location Name'],
  countryCode: ['Iptc4xmpCore:CountryCode', null, 'Country/Primary Location Code']
};
const extended = { location: 'Sublocation', city: 'City', province: 'ProvinceState', country: 'CountryName', countryCode: 'CountryCode' };
const contentLocation = { location: 'Content Location Name', countryCode: 'Content Location Code' };
const xmpAliases = { software: 'CreatorTool', modified: 'ModifyDate', digitized: 'CreateDate' };
const native = {
  taken: 'DateTimeOriginal', modified: 'DateTime', digitized: 'DateTimeDigitized',
  make: 'Make', model: 'Model', lensMake: 'LensMake', lensModel: 'LensModel', software: 'Software',
  serialNumber: 'BodySerialNumber', lensSerialNumber: 'LensSerialNumber', iso: 'ISOSpeedRatings',
  fNumber: 'FNumber', exposureTime: 'ExposureTime', focalLength: 'FocalLength',
  artist: 'Artist', exifCopyright: 'Copyright', imageDescription: 'ImageDescription'
};

function coordinate(value) {
  const match = /^([-+]?\d+(?:\.\d+)?)([NSEW]?)$/i.exec(value);
  if (match) return Number(match[1]) * (/[SW]/i.test(match[2]) ? -1 : 1);
}

function decimal(value) {
  return Number.isFinite(value) ? value.toFixed(9).replace(/\.?0+$/, '') : '';
}

async function read(file) {
  const buffer = await file.arrayBuffer();
  const tags = await load(buffer, {
    expanded: true, async: true, excludeTags: { mpf: true, thumbnail: true },
    decompress: { maxDecompressedSize: 2 * 1024 * 1024 }
  });
  const type = tags.file.FileType.value;
  const ext = file.name?.split('.').pop().toLowerCase();
  if (!['jpeg', 'png', 'webp', 'avif'].includes(type) || (ext && type !== (ext === 'jpg' ? 'jpeg' : ext))) {
    throw new Error('图片内容与扩展名不符，请检查文件格式。');
  }

  const { gps, exif, xmp, iptc } = tags;
  const address = xmp?.LocationCreated?.value?.[0] || xmp?.LocationShown?.value?.[0];
  const fields = {};
  for (const [field, [name, , legacy]] of Object.entries(properties)) {
    const key = name.split(':')[1];
    const old = iptc?.[legacy] ?? iptc?.[contentLocation[field]];
    const value = Array.isArray(old) ? old.map(t => t.description).join(', ') : old?.description;
    const place = address?.[extended[field]] ?? (field === 'location' ? address?.LocationName : undefined);
    fields[field] = String(xmp?.[key]?.description ?? place?.description ?? value ?? '');
  }
  const position = xmp?.GPSLatitude ? xmp : address;
  fields.latitude = decimal(gps?.Latitude ?? coordinate(position?.GPSLatitude?.description));
  fields.longitude = decimal(gps?.Longitude ?? coordinate(position?.GPSLongitude?.description));
  const height = xmp?.GPSAltitude ? xmp : address;
  const [meters, scale = 1] = String(height?.GPSAltitude?.value).split('/');
  fields.altitude = decimal(gps?.Altitude ?? (meters / scale * (height?.GPSAltitudeRef?.value === '1' ? -1 : 1)));
  for (const [field, key] of Object.entries(native)) {
    const tag = exif?.[key] ?? xmp?.[xmpAliases[field] || key];
    let value = String(tag?.description ?? '');
    if (['taken', 'modified', 'digitized'].includes(field)) {
      value = value.replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3').replace('T', ' ');
    }
    if (tag && ['fNumber', 'exposureTime', 'focalLength'].includes(field)) {
      const [n, d = 1] = Array.isArray(tag.value) ? tag.value : String(tag.value).split('/').map(Number);
      value = field === 'exposureTime' && d !== 1 ? n + '/' + d : decimal(n / d);
    }
    fields[field] = String(value);
  }
  return { type, buffer, tags, fields };
}

export async function extract(file) {
  const { tags, fields } = await read(file);
  const details = {};
  for (const group of ['file', 'exif', 'gps', 'iptc', 'xmp', 'png', 'riff', 'jfif', 'icc']) {
    if (!tags[group]) continue;
    for (const [key, tag] of Object.entries(tags[group])) {
      if (key === '_raw' || key === 'about') continue;
      const value = group === 'gps' ? tag : Array.isArray(tag) ? tag.map(t => t.description) : tag.description;
      if (value !== undefined && value !== '') details[group.toUpperCase() + ' · ' + key] = value;
    }
  }
  const editable = {};
  for (const [field, key] of Object.entries(native)) {
    editable['EXIF · ' + key] = field;
    editable['XMP · ' + (xmpAliases[field] || key)] = field;
  }
  for (const [field, [name, , legacy]] of Object.entries(properties)) {
    editable['XMP · ' + name.split(':')[1]] = field;
    if (legacy) editable['IPTC · ' + legacy] = field;
    if (contentLocation[field]) editable['IPTC · ' + contentLocation[field]] = field;
  }
  for (const key of ['Latitude', 'Longitude', 'Altitude']) {
    for (const prefix of ['EXIF · GPS', 'GPS · ', 'XMP · GPS']) editable[prefix + key] = key.toLowerCase();
  }
  return { fields, details, editable };
}

// 改过的坐标以原生 EXIF 为准，移除旧的 XMP 坐标，避免不同查看器读到两个位置。
function updateXmp(original, changes, orientation, removeLocation) {
  if (original && !Object.keys(changes).length) return;
  if (!original && !Object.keys(changes).some(key => properties[key] && changes[key])) return;
  const xml = original || '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="' + rdf + '"/></x:xmpmeta><?xpacket end="w"?>';
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.getElementsByTagNameNS(rdf, 'RDF')[0];
  if (!root || doc.doctype || doc.querySelector('parsererror')) throw new Error('原有 XMP 结构复杂，无法安全编辑。');
  const desc = doc.createElementNS(rdf, 'rdf:Description');
  desc.setAttributeNS(rdf, 'rdf:about', '');

  function obsolete(node) {
    const key = node.localName;
    if (removeLocation && /^(GPS|LocationCreated$|LocationShown$)/.test(key)) return true;
    if ('latitude' in changes && /^GPS(Latitude|Longitude)/.test(key)) return true;
    if ('altitude' in changes && /^GPSAltitude/.test(key)) return true;
    if (node.namespaceURI === namespaces.xmp) {
      return Object.keys(xmpAliases).some(field => field in changes && xmpAliases[field] === key);
    }
    if (['http://ns.adobe.com/tiff/1.0/', 'http://ns.adobe.com/exif/1.0/', 'http://cipa.jp/exif/1.0/'].includes(node.namespaceURI)) {
      return Object.keys(changes).some(field => native[field] === key);
    }
    if (node.namespaceURI === 'http://iptc.org/std/Iptc4xmpExt/2008-02-29/') {
      if (key === 'LocationName' && 'location' in changes) return true;
      return Object.keys(extended).some(field => field in changes && extended[field] === key);
    }
    return false;
  }
  for (const node of [...root.getElementsByTagName('*')]) {
    if (obsolete(node)) node.remove();
    for (const attr of [...node.attributes]) if (obsolete(attr)) node.removeAttributeNode(attr);
  }
  for (const [field, [name, list]] of Object.entries(properties)) {
    if (!(field in changes)) continue;
    const value = changes[field];
    const [prefix, key] = name.split(':');
    const namespace = namespaces[prefix];
    for (const node of root.children) {
      node.removeAttributeNS(namespace, key);
      for (const child of [...node.children]) {
        if (child.namespaceURI === namespace && child.localName === key) child.remove();
      }
    }
    if (!value) continue;
    if (field === 'rating' && !/^(?:-1|[0-5])$/.test(value)) throw new Error('评分应为 -1 至 5 的整数。');
    desc.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:' + prefix, namespace);
    const property = doc.createElementNS(namespace, name);
    if (list) {
      const container = doc.createElementNS(rdf, 'rdf:' + list);
      const items = list === 'Bag' ? value.split(/[,，]/).map(s => s.trim()).filter(Boolean) : [value];
      for (const item of items) {
        const li = doc.createElementNS(rdf, 'rdf:li');
        if (list === 'Alt') li.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:lang', 'x-default');
        li.textContent = item;
        container.append(li);
      }
      property.append(container);
    } else property.textContent = value;
    desc.append(property);
  }
  if (!original && orientation >= 2 && orientation <= 8) {
    const tiff = 'http://ns.adobe.com/tiff/1.0/';
    desc.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:tiff', tiff);
    const tag = doc.createElementNS(tiff, 'tiff:Orientation');
    tag.textContent = orientation;
    desc.append(tag);
  }
  if (desc.childElementCount) root.append(desc);
  return encoder.encode(new XMLSerializer().serializeToString(doc));
}

function invalid() {
  throw new Error('图片结构异常或含额外数据，无法安全改写。');
}

function unsupportedLocation() {
  throw new Error('图片含无法安全改写的位置标签，请使用「清除元信息」移除全部标签。');
}

function signature(data, offset, length) {
  return String.fromCharCode(...data.subarray(offset, offset + length));
}

// JPEG 的旧 IPTC-IIM 数据保存在 Photoshop 资源 0x0404 中。
// 已改写到 XMP 的旧值需移除，其余数据集和图像资源逐字节保留。
function filterIptc(segment, removed) {
  const view = new DataView(segment.buffer, segment.byteOffset, segment.length);
  const parts = [segment.subarray(0, 18)];
  let p = 18;
  while (p < segment.length) {
    const start = p;
    if (signature(segment, p, 4) !== '8BIM') invalid();
    const id = view.getUint16(p + 4);
    p += 6 + ((segment[p + 6] + 2) & ~1);
    const size = view.getUint32(p);
    p += 4;
    const end = p + size;
    if (end > segment.length) invalid();
    if (id === 0x0404) {
      const head = segment.subarray(start, p);
      parts.push(head);
      let remaining = 0;
      while (p < end) {
        const length = view.getUint16(p + 3);
        const next = p + 5 + length;
        if (segment[p] !== 0x1c || length > 32767 || next > end) invalid();
        if (!removed.has(view.getUint16(p + 1))) {
          parts.push(segment.subarray(p, next));
          remaining += next - p;
        }
        p = next;
      }
      view.setUint32(start + head.length - 4, remaining);
      if (remaining % 2) parts.push(new Uint8Array(1));
    } else parts.push(segment.subarray(start, end + size % 2));
    p = end + size % 2;
  }
  view.setUint16(2, parts.reduce((sum, part) => sum + part.length, 0) - 2);
  return new Blob(parts);
}

function replaceExif(block, edits) {
  if (edits.clear) return edits.exif;
  if (!edits.changes) return;
  const tiff = block && signature(block, 0, 6) === 'Exif\0\0' ? block.subarray(6) : block;
  return editExif(tiff, edits.changes);
}

function jpeg(data, view, edits) {
  const { clear, xmp, removed } = edits;
  const prefix = 'http://ns.adobe.com/xap/1.0/\0';
  const parts = [data.subarray(0, 2)];
  let insert = 1;
  let foundXmp = false, block;
  let offset = 2;
  while (offset < data.length) {
    const start = offset;
    if (data[offset] !== 255) invalid();
    while (data[offset] === 255) offset++;
    const marker = data[offset++];
    if (marker === 0xd9) {
      if (offset !== data.length) invalid();
      parts.push(data.subarray(start));
      for (const [id, bytes] of [[prefix, xmp], ['Exif\0\0', replaceExif(block, edits)]]) {
        if (!bytes) continue;
        const header = encoder.encode(id);
        const length = 2 + header.length + bytes.length;
        if (length > 65535) throw new Error('JPEG 的元信息超过单个数据段上限，请缩短内容。');
        parts.splice(insert, 0, new Uint8Array([255, 225, length >> 8, length]), header, bytes);
      }
      return new Blob(parts, { type: 'image/jpeg' });
    }
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > data.length) invalid();
    const id = signature(data, offset + 2, Math.min(length - 2, prefix.length));
    offset += length;
    // 扫描数据内的 FF00 和重启标记属于画面；渐进式 JPEG 可含多个扫描段。
    if (marker === 0xda) {
      while (true) {
        offset = data.indexOf(255, offset);
        if (offset === -1) invalid();
        const next = data[offset + 1];
        if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
        offset += 2;
      }
    }
    const jfif = marker === 0xe0 && id.startsWith('JFIF\0') && length === 16;
    if (clear) {
      const color = (marker === 0xe2 && id.startsWith('ICC_PROFILE\0')) ||
        (marker === 0xee && id.startsWith('Adobe') && length === 14);
      if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef && !jfif && !color)) continue;
    } else if (marker === 0xe1 && edits.location && (id.startsWith('http://ns.adobe.com/xmp/ext') || (id === prefix && !xmp))) {
      unsupportedLocation();
    } else if (marker === 0xe1 && id === prefix && xmp) {
      if (!edits.hasXmp || foundXmp) invalid();
      foundXmp = true;
      continue;
    } else if (marker === 0xe1 && id.startsWith('Exif\0\0') && edits.changes) {
      if (block) invalid();
      block = data.subarray(offset - length + 2, offset);
      continue;
    } else if (marker === 0xed && id.startsWith('Photoshop 3.0\0') && removed.size) {
      parts.push(filterIptc(data.subarray(start, offset), removed));
      continue;
    }
    parts.push(data.subarray(start, offset));
    if (jfif || (marker === 0xe1 && id.startsWith('Exif\0\0'))) insert = parts.length;
  }
  invalid();
}

function png(data, view, edits) {
  const { clear, xmp } = edits;
  const prefix = 'XML:com.adobe.xmp\0';
  const parts = [data.subarray(0, 8)];
  let foundXmp = false, block;
  let offset = 8;
  while (offset < data.length) {
    const start = offset;
    const length = view.getUint32(start);
    const type = signature(data, start + 4, 4);
    offset += length + 12;
    if (offset > data.length) invalid();
    if (clear) {
      if (['eXIf', 'iTXt', 'tEXt', 'zTXt', 'tIME'].includes(type)) continue;
    } else if (edits.location && ['iTXt', 'zTXt', 'tEXt'].includes(type) &&
      /^(Raw profile type (iptc|exif|xmp|8bim)|XML:com\.adobe\.xmp)/i.test(signature(data, start + 8, Math.min(32, length))) &&
      !(type === 'iTXt' && xmp && signature(data, start + 8, prefix.length) === prefix)) {
      unsupportedLocation();
    } else if (xmp && type === 'iTXt' && signature(data, start + 8, prefix.length) === prefix) {
      if (!edits.hasXmp || foundXmp) invalid();
      foundXmp = true;
      continue;
    } else if (type === 'eXIf' && edits.changes) {
      if (block) invalid();
      block = data.subarray(start + 8, offset - 4);
      continue;
    }
    parts.push(data.subarray(start, offset));
    if (type !== 'IEND') continue;
    if (offset !== data.length) invalid();
    for (const [id, bytes] of [['iTXt' + prefix + '\0\0\0\0', xmp], ['eXIf', replaceExif(block, edits)]]) {
      if (!bytes) continue;
      const header = encoder.encode(id);
      const chunk = new Uint8Array(8 + header.length + bytes.length);
      const out = new DataView(chunk.buffer);
      out.setUint32(0, chunk.length - 12);
      chunk.set(header, 4);
      chunk.set(bytes, 4 + header.length);
      let crc = -1;
      for (const byte of chunk.subarray(4, -4)) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
      out.setUint32(chunk.length - 4, ~crc);
      parts.splice(2, 0, chunk);
    }
    return new Blob(parts, { type: 'image/png' });
  }
  invalid();
}

function webp(data, view, edits) {
  if (view.getUint32(4, true) + 8 !== data.length) invalid();
  const parts = [data.subarray(0, 12)];
  const { clear, xmp } = edits;
  let foundXmp = false, block, header;
  let offset = 12;
  while (offset < data.length) {
    const start = offset;
    const type = signature(data, start, 4);
    const length = view.getUint32(start + 4, true);
    offset += length + 8 + (length & 1);
    if (offset > data.length) invalid();
    if (type === 'XMP ' && edits.location && !xmp) unsupportedLocation();
    if (type === 'XMP ' && (clear || xmp)) {
      if (!clear && (!edits.hasXmp || foundXmp)) invalid();
      foundXmp = true;
      continue;
    }
    if (type === 'EXIF' && (clear || edits.changes)) {
      if (block && !clear) invalid();
      block = data.subarray(start + 8, start + 8 + length);
      continue;
    }
    if (type === 'VP8X') {
      if (length !== 10) invalid();
      header = data.subarray(start, offset);
    }
    parts.push(data.subarray(start, offset));
  }
  const exif = replaceExif(block, edits);
  if (!header && (xmp || exif)) {
    // 简单 WebP 新增元信息需升级为 VP8X 容器，保留原始压缩数据。
    const type = signature(data, 12, 4);
    let w, h, alpha = 0;
    if (type === 'VP8 ') {
      w = (view.getUint16(26, true) & 0x3fff) - 1;
      h = (view.getUint16(28, true) & 0x3fff) - 1;
    } else if (type === 'VP8L') {
      const size = view.getUint32(21, true);
      w = size & 0x3fff;
      h = (size >>> 14) & 0x3fff;
      alpha = (size >>> 24) & 16;
    } else invalid();
    header = new Uint8Array([86, 80, 56, 88, 10, 0, 0, 0, alpha, 0, 0, 0, w, w >> 8, 0, h, h >> 8, 0]);
    parts.splice(1, 0, header);
  }
  if (header) {
    if (clear) header[8] &= ~12;
    if (edits.changes) header[8] &= ~8;
    if (exif) header[8] |= 8;
    if (xmp) header[8] |= 4;
  }
  for (const [id, payload] of [['EXIF', exif], ['XMP ', xmp]]) {
    if (!payload) continue;
    const chunk = new Uint8Array(8);
    chunk.set(encoder.encode(id));
    new DataView(chunk.buffer).setUint32(4, payload.length, true);
    parts.push(chunk, payload, new Uint8Array(payload.length & 1));
  }
  view.setUint32(4, parts.reduce((sum, part) => sum + part.length, 0) - 8, true);
  return new Blob(parts, { type: 'image/webp' });
}

export async function write(file, fields, { signal, removeLocation }) {
  const { type, buffer, tags, fields: current } = await read(file);
  signal.throwIfAborted();
  const orientation = tags.exif?.Orientation?.value ?? Number(tags.xmp?.Orientation?.value);
  const edits = { clear: !fields, removed: new Set() };
  if (fields) {
    const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== current[key]));
    if (removeLocation) for (const key of Object.keys(extended)) changes[key] = '';
    if (removeLocation || 'latitude' in changes || 'longitude' in changes) {
      changes.latitude = removeLocation ? '' : fields.latitude;
      changes.longitude = removeLocation ? '' : fields.longitude;
      if (!changes.latitude) changes.altitude = '';
    }
    const exif = Object.fromEntries(Object.entries(changes).filter(([key]) => !Object.hasOwn(properties, key)));
    edits.location = 'latitude' in changes || 'altitude' in changes || Object.keys(extended).some(key => key in changes);
    // IPTC-IIM 的 Content Location 和拍摄地可以同时存在。
    if ('location' in changes) edits.removed.add(0x021b);
    if ('countryCode' in changes) edits.removed.add(0x021a);
    if (Object.keys(exif).length) edits.changes = exif;
    for (const key of Object.keys(changes)) {
      const tag = tags.iptc?.[properties[key]?.[2]];
      if (tag) edits.removed.add(Array.isArray(tag) ? tag[0].id : tag.id);
    }
    const original = tags.xmp?._raw;
    edits.hasXmp = !!original;
    edits.xmp = updateXmp(original, changes, orientation, removeLocation);
  } else if (orientation >= 2 && orientation <= 8) {
    // 仅重建包含方向与色度定位的 TIFF，不携带相机信息或缩略图。
    const chroma = tags.exif?.YCbCrPositioning?.value === 2 ? 2 : 1;
    edits.exif = new Uint8Array([
      73, 73, 42, 0, 8, 0, 0, 0, 2, 0,
      18, 1, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0,
      19, 2, 3, 0, 1, 0, 0, 0, chroma, 0, 0, 0, 0, 0, 0, 0
    ]);
  }
  const encode = { jpeg, png, webp }[type];
  if (!encode) throw new Error('此图片需先转为 PNG 再写入元信息。');
  return encode(new Uint8Array(buffer), new DataView(buffer), edits);
}
