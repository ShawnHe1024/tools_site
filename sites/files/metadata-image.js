import { load } from './vendor/exifreader.js';

const encoder = new TextEncoder();
const dc = 'http://purl.org/dc/elements/1.1/';
const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const properties = {
  title: ['title', 'Alt'], author: ['creator', 'Seq'], description: ['description', 'Alt'],
  keywords: ['subject', 'Bag'], copyright: ['rights', 'Alt']
};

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
  const fields = {};
  for (const [field, [key]] of Object.entries(properties)) {
    fields[field] = String(tags.xmp?.[key]?.description ?? '');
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
      const value = group === 'gps' ? tag : tag.description;
      if (value !== undefined && value !== '') details[group.toUpperCase() + ' · ' + key] = value;
    }
  }
  return { fields, details };
}

// 仅替换变更过的 Dublin Core 字段，保留其余 XMP 属性和其他元信息块。
function updateXmp(original, current, fields, orientation) {
  const xml = original || '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="' + rdf + '"/></x:xmpmeta><?xpacket end="w"?>';
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.getElementsByTagNameNS(rdf, 'RDF')[0];
  if (!root || doc.doctype || doc.querySelector('parsererror')) throw new Error('原有 XMP 结构复杂，无法安全编辑。');
  const desc = doc.createElementNS(rdf, 'rdf:Description');
  desc.setAttributeNS(rdf, 'rdf:about', '');
  desc.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:dc', dc);
  for (const [field, [key, list]] of Object.entries(properties)) {
    const value = fields[field];
    if (value === current[field]) continue;
    for (const node of root.children) {
      node.removeAttributeNS(dc, key);
      for (const child of [...node.children]) {
        if (child.namespaceURI === dc && child.localName === key) child.remove();
      }
    }
    if (!value) continue;
    const property = doc.createElementNS(dc, 'dc:' + key);
    const container = doc.createElementNS(rdf, 'rdf:' + list);
    const items = list === 'Bag' ? value.split(/[,，]/).map(s => s.trim()).filter(Boolean) : [value];
    for (const item of items) {
      const li = doc.createElementNS(rdf, 'rdf:li');
      if (list === 'Alt') li.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:lang', 'x-default');
      li.textContent = item;
      container.append(li);
    }
    property.append(container);
    desc.append(property);
  }
  // 部分查看器一旦存在 XMP 就优先从中读取方向。新建时与原有旋转标签保持一致。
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

function signature(data, offset, length) {
  return String.fromCharCode(...data.subarray(offset, offset + length));
}

function jpeg(data, view, clear, exif, xmp, hasXmp) {
  const prefix = 'http://ns.adobe.com/xap/1.0/\0';
  const parts = [data.subarray(0, 2)];
  let insert = 1;
  let foundXmp = false;
  let offset = 2;
  while (offset < data.length) {
    const start = offset;
    if (data[offset] !== 255) invalid();
    while (data[offset] === 255) offset++;
    const marker = data[offset++];
    if (marker === 0xd9) {
      if (offset !== data.length) invalid();
      parts.push(data.subarray(start));
      if (xmp || exif) {
        const header = encoder.encode(xmp ? prefix : 'Exif\0\0');
        const length = 2 + header.length + (xmp || exif).length;
        if (length > 65535) throw new Error('JPEG 的 XMP 超过单个数据段上限，请缩短内容。');
        parts.splice(insert, 0, new Uint8Array([255, 225, length >> 8, length]), header, xmp || exif);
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
    } else if (marker === 0xe1 && id === prefix) {
      if (!hasXmp || foundXmp) invalid();
      foundXmp = true;
      continue;
    }
    parts.push(data.subarray(start, offset));
    if (jfif || (marker === 0xe1 && id.startsWith('Exif\0\0'))) insert = parts.length;
  }
  invalid();
}

function png(data, view, clear, exif, xmp, hasXmp) {
  const prefix = 'XML:com.adobe.xmp\0';
  const parts = [data.subarray(0, 8)];
  let foundXmp = false;
  let offset = 8;
  while (offset < data.length) {
    const start = offset;
    const length = view.getUint32(start);
    const type = signature(data, start + 4, 4);
    offset += length + 12;
    if (offset > data.length) invalid();
    if (clear) {
      if (['eXIf', 'iTXt', 'tEXt', 'zTXt', 'tIME'].includes(type)) continue;
    } else if (type === 'iTXt' && signature(data, start + 8, prefix.length) === prefix) {
      if (!hasXmp || foundXmp) invalid();
      foundXmp = true;
      continue;
    }
    parts.push(data.subarray(start, offset));
    if (type === 'IHDR' && (xmp || exif)) {
      const header = encoder.encode(xmp ? 'iTXt' + prefix + '\0\0\0\0' : 'eXIf');
      const chunk = new Uint8Array(8 + header.length + (xmp || exif).length);
      const out = new DataView(chunk.buffer);
      out.setUint32(0, chunk.length - 12);
      chunk.set(header, 4);
      chunk.set(xmp || exif, 4 + header.length);
      let crc = -1;
      for (const byte of chunk.subarray(4, -4)) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
      out.setUint32(chunk.length - 4, ~crc);
      parts.push(chunk);
    }
    if (type === 'IEND') {
      if (offset !== data.length) invalid();
      return new Blob(parts, { type: 'image/png' });
    }
  }
  invalid();
}

function webp(data, view, clear, exif, xmp, hasXmp) {
  if (view.getUint32(4, true) + 8 !== data.length) invalid();
  const parts = [data.subarray(0, 12)];
  let foundXmp = false;
  let offset = 12;
  while (offset < data.length) {
    const start = offset;
    const type = signature(data, start, 4);
    const length = view.getUint32(start + 4, true);
    offset += length + 8 + (length & 1);
    if (offset > data.length) invalid();
    if (type === 'XMP ') {
      if (!clear && (!hasXmp || foundXmp)) invalid();
      foundXmp = true;
      continue;
    }
    if (clear && type === 'EXIF') continue;
    if (type === 'VP8X') {
      if (length !== 10) invalid();
      if (clear) data[start + 8] &= ~12;
      data[start + 8] |= xmp ? 4 : exif ? 8 : 0;
    } else if (start === 12 && xmp) {
      // 简单 WebP 新增 XMP 需升级为 VP8X 容器；保留原始 VP8/VP8L 压缩数据。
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
      parts.push(new Uint8Array([86, 80, 56, 88, 10, 0, 0, 0, 4 | alpha, 0, 0, 0, w, w >> 8, 0, h, h >> 8, 0]));
    }
    parts.push(data.subarray(start, offset));
  }
  if (xmp || exif) {
    const payload = xmp || exif;
    const header = new Uint8Array(8);
    header.set(encoder.encode(xmp ? 'XMP ' : 'EXIF'));
    new DataView(header.buffer).setUint32(4, payload.length, true);
    parts.push(header, payload, new Uint8Array(payload.length & 1));
  }
  view.setUint32(4, parts.reduce((sum, part) => sum + part.length, 0) - 8, true);
  return new Blob(parts, { type: 'image/webp' });
}

export async function write(file, fields, { signal }) {
  const { type, buffer, tags, fields: current } = await read(file);
  signal.throwIfAborted();
  const original = tags.xmp?._raw;
  const orientation = tags.exif?.Orientation?.value ?? Number(tags.xmp?.Orientation?.value);
  const xmp = fields && updateXmp(original, current, fields, orientation);
  // 有旋转或镜像时，仅重建包含方向与色度定位的 TIFF，不携带相机信息或缩略图。
  const chroma = tags.exif?.YCbCrPositioning?.value === 2 ? 2 : 1;
  const exif = !fields && orientation >= 2 && orientation <= 8 && new Uint8Array([
    73, 73, 42, 0, 8, 0, 0, 0, 2, 0,
    18, 1, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0,
    19, 2, 3, 0, 1, 0, 0, 0, chroma, 0, 0, 0, 0, 0, 0, 0
  ]);
  const encode = { jpeg, png, webp }[type];
  if (!encode) throw new Error('此图片需先转为 PNG 再写入元信息。');
  return encode(new Uint8Array(buffer), new DataView(buffer), !fields, exif, xmp, !!original);
}
