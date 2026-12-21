const xmlLimit = 2 * 1024 * 1024;
const signed = '检测到数字签名，重新保存会使签名失效，仅支持提取。';

async function readXmp(stream, PDFName) {
  const filter = stream.dict.lookup(PDFName.of('Filter'));
  let data = new Blob([stream.getContents()]).stream();
  if (filter) {
    if (!['/FlateDecode', '[ /FlateDecode ]'].includes(String(filter))) return '无法解码此 XMP 压缩格式。';
    data = data.pipeThrough(new DecompressionStream('deflate'));
  }
  const reader = data.getReader();
  const decoder = new TextDecoder();
  let xml = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return (xml + decoder.decode()).trim();
      xml += decoder.decode(value, { stream: true });
      if (xml.length > xmlLimit) return 'XMP 超过 200 万字符，已跳过。';
    }
  } finally {
    await reader.cancel();
  }
}

const pdfKeys = {
  Title: 'dc:title', Author: 'dc:creator', Subject: 'dc:description',
  Keywords: 'pdf:Keywords', Creator: 'xmp:CreatorTool', Producer: 'pdf:Producer',
  CreationDate: 'xmp:CreateDate', ModDate: 'xmp:ModifyDate'
};
const pdfDates = { CreationDate: 'created', ModDate: 'modified' };

// 只转换完整的 PDF 日期，保留原始时区和非标准日期以便原样回写。
function displayDate(value) {
  return value.replace(/^D:(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/, '$1-$2-$3T$4:$5:$6')
    .replace(/([+-]\d\d)'?(\d\d)'?$/, '$1:$2');
}

function documentDate(value) {
  const iso = value.trim().replace(' ', 'T');
  const date = new Date(iso);
  const day = iso.slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?$/.test(iso) ||
      !Number.isFinite(date.getTime()) || new Date(day).toISOString().slice(0, 10) !== day) {
    throw new Error('文档日期无效，请按 YYYY-MM-DD HH:mm:ss 或带时区的 ISO 8601 格式填写。');
  }
  return date;
}

async function pdfProperties(file, fields, options) {
  const { PDFDocument, PDFName, PDFRef, PDFDict, PDFArray, PDFRawStream } = await import('./vendor/pdf-lib.js?v=2');
  const key = PDFName.of;
  let pdf;
  try {
    pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, throwOnInvalidObject: true });
  } catch (error) {
    if (error.message.includes('is encrypted')) throw new Error('PDF 已加密，请提供未加密的文件。');
    throw new Error('无法读取 PDF，请检查文件是否完整。', { cause: error });
  }
  const { context, catalog } = pdf;
  const trailer = context.trailerInfo;
  const objects = context.enumerateIndirectObjects();
  const readOnly = objects.some(([, obj]) => obj instanceof PDFDict &&
    (obj.get(key('Type')) === key('Sig') || obj.has(key('ByteRange')) && obj.has(key('Contents')))) ? signed : '';
  const info = context.lookup(trailer.Info);
  if (fields === undefined) {
    const details = { 页数: pdf.getPageCount() };
    if (info instanceof PDFDict) {
      details.Info = Object.fromEntries(info.keys().map(k => {
        const value = info.lookup(k);
        return [k.decodeText(), value?.decodeText?.() ?? String(value)];
      }));
    }
    const xmp = catalog.lookup(key('Metadata'));
    if (xmp) details.XMP = await readXmp(xmp, PDFName);
    // 一些生成器只写 XMP，无 Info 字典。保留原始 XML 供导出。
    const xml = details.XMP?.startsWith('<') && !/<!DOCTYPE/i.test(details.XMP)
      ? new DOMParser().parseFromString(details.XMP, 'application/xml') : null;
    const descriptions = Array.from(xml?.getElementsByTagName('rdf:Description') || []);
    const values = {};
    for (const [k, tag] of Object.entries(pdfKeys)) {
      const node = xml?.getElementsByTagName(tag)[0];
      const items = Array.from(node?.getElementsByTagName('rdf:li') || [], li => li.textContent);
      const text = items.length ? (k === 'Author' ? items.join(', ') : items[0]) : node?.textContent;
      const attr = descriptions.find(d => d.hasAttribute(tag))?.getAttribute(tag);
      const value = details.Info?.[k] ?? text?.trim() ?? attr ?? '';
      if (pdfDates[k]) values[pdfDates[k]] = displayDate(value);
      else values[k.toLowerCase()] = value;
    }
    return { fields: values, details, readOnly };
  }
  if (readOnly) throw new Error(readOnly);
  options.signal.throwIfAborted();
  // 统一写入 Info，移除可能包含旧值的文档级 XMP。
  catalog.delete(key('Metadata'));
  if (!fields) {
    delete trailer.Info;
    delete trailer.ID;
  } else {
    for (const k of Object.keys(pdfKeys)) {
      const value = fields[pdfDates[k] || k.toLowerCase()];
      const original = info?.lookup(key(k))?.decodeText?.() ?? '';
      if (value === (pdfDates[k] ? displayDate(original) : original)) continue;
      if (!value) info?.delete(key(k));
      else if (k === 'CreationDate') pdf.setCreationDate(documentDate(value));
      else if (k === 'ModDate') pdf.setModificationDate(documentDate(value));
      else pdf['set' + k](k === 'Keywords' ? [value] : value);
    }
  }

  // pdf-lib 默认也会写回失去引用的对象。仅保留从新 trailer 可达的对象，
  // 避免旧版 Info、XMP 或间接引用的作者字符串留在输出文件。
  const pending = Object.values(trailer);
  const used = new Set();
  while (pending.length) {
    let value = pending.pop();
    if (value instanceof PDFRef) {
      if (used.has(value)) continue;
      used.add(value);
      pending.push(context.lookup(value));
      continue;
    }
    if (value instanceof PDFRawStream) value = value.dict;
    if (value instanceof PDFDict) for (const item of value.values()) pending.push(item);
    if (value instanceof PDFArray) for (const item of value.asArray()) pending.push(item);
  }
  for (const [ref] of objects) if (!used.has(ref)) context.delete(ref);
  options.progress(0.75);
  const bytes = await pdf.save({ updateFieldAppearances: false });
  options.signal.throwIfAborted();
  return new Blob([bytes], { type: 'application/pdf' });
}

const officeParts = {
  core: {
    namespace: 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
    root: 'cp:coreProperties',
    relationship: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
    contentType: 'application/vnd.openxmlformats-package.core-properties+xml',
    tags: {
      title: 'dc:title', author: 'dc:creator', subject: 'dc:subject', description: 'dc:description',
      keywords: 'cp:keywords', category: 'cp:category', contentStatus: 'cp:contentStatus',
      lastModifiedBy: 'cp:lastModifiedBy', created: 'dcterms:created', modified: 'dcterms:modified'
    }
  },
  extended: {
    namespace: 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties',
    root: 'Properties',
    relationship: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties',
    contentType: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
    tags: { company: 'Company', manager: 'Manager', application: 'Application' }
  }
};
const namespaces = { dc: 'http://purl.org/dc/elements/1.1/', dcterms: 'http://purl.org/dc/terms/' };

async function readXml(entry) {
  // 只展开属性和索引 XML，按实际解压长度限制单个部件。
  const xml = await new Promise((resolve, reject) => {
    let text = '';
    const stream = entry.internalStream('string');
    stream.on('data', chunk => {
      if (text.length + chunk.length > xmlLimit) {
        stream.pause();
        reject(new Error('Office 属性或索引 XML 太大，已停止处理。'));
      } else text += chunk;
    }).on('error', reject).on('end', () => resolve(text)).resume();
  });
  if (/<!DOCTYPE/i.test(xml)) throw new Error('不支持带有 DTD 声明的 Office 文件。');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error(entry.name + ' 的 XML 格式有误。');
  return doc.documentElement;
}

async function officeProperties(file, fields, options) {
  const { default: JSZip } = await import('./vendor/jszip.js');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const main = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };
  const extension = file.name.split('.').pop().toLowerCase();
  if (!zip.file(main[extension]) || !zip.file('_rels/.rels') || !zip.file('[Content_Types].xml')) {
    throw new Error('文件内容与 Office 扩展名不符，请检查文档。');
  }
  const rels = await readXml(zip.file('_rels/.rels'));
  const links = [...rels.children];
  const readOnly = links.some(r => r.getAttribute('Type').includes('/digital-signature/')) ? signed : '';
  const paths = { core: 'docProps/core.xml', extended: 'docProps/app.xml', custom: 'docProps/custom.xml' };
  const props = [];
  for (const link of links) {
    const kind = link.getAttribute('Type').split('/').pop().replace(/-properties$/, '');
    if (!Object.hasOwn(paths, kind) && kind !== 'thumbnail') continue;
    const path = link.getAttribute('Target').replace(/^\/+/, '');
    if (!/^docProps\/[^/]+$/i.test(path)) throw new Error('不支持此 Office 文件的属性路径。');
    paths[kind] = path;
    props.push(link);
  }
  if (fields === undefined) {
    const details = {};
    for (const [kind, path] of Object.entries(paths)) {
      if (!zip.file(path)) continue;
      if (kind === 'thumbnail') {
        details.缩略图 = path;
        continue;
      }
      const root = await readXml(zip.file(path));
      details[kind] = Object.fromEntries([...root.children].map(node =>
        [node.getAttribute('name') || node.localName, node.textContent]));
    }
    const values = {};
    for (const [kind, { tags }] of Object.entries(officeParts)) {
      for (const [field, tag] of Object.entries(tags)) {
        values[field] = details[kind]?.[tag.split(':').pop()] ?? '';
      }
    }
    return { fields: values, details, readOnly };
  }
  if (readOnly) throw new Error(readOnly);
  options.signal.throwIfAborted();
  const saveXml = (path, root) => zip.file(path, new XMLSerializer().serializeToString(root));
  let types;
  if (!fields) {
    types = await readXml(zip.file('[Content_Types].xml'));
    const removed = Object.values(paths);
    for (const path of removed) zip.remove(path);
    for (const link of props) link.remove();
    for (const node of [...types.children]) {
      if (removed.includes(node.getAttribute('PartName')?.slice(1))) node.remove();
    }
    zip.comment = '';
    zip.forEach((_, entry) => { entry.comment = ''; });
  } else {
    for (const [kind, part] of Object.entries(officeParts)) {
      const path = paths[kind];
      const entry = zip.file(path);
      const root = entry ? await readXml(entry)
        : document.implementation.createDocument(part.namespace, part.root).documentElement;
      let changed = false;
      for (const [field, tag] of Object.entries(part.tags)) {
        const value = fields[field];
        const old = [...root.children].find(child => child.localName === tag.split(':').pop());
        if (value === (old?.textContent ?? '')) continue;
        changed = true;
        if (!value) {
          old.remove();
          continue;
        }
        const prefix = tag.split(':')[0];
        const node = old || root.ownerDocument.createElementNS(namespaces[prefix] || root.namespaceURI, tag);
        if (prefix === 'dcterms') {
          root.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:dcterms', namespaces.dcterms);
          node.setAttributeNS('http://www.w3.org/2001/XMLSchema-instance', 'xsi:type', 'dcterms:W3CDTF');
          node.textContent = documentDate(value).toISOString().replace('.000Z', 'Z');
        } else node.textContent = value;
        if (!old) root.append(node);
      }
      if (!changed) continue;
      saveXml(path, root);
      if (!props.some(link => link.getAttribute('Type').endsWith('/' + kind + '-properties'))) {
        types ||= await readXml(zip.file('[Content_Types].xml'));
        const link = rels.ownerDocument.createElementNS(rels.namespaceURI, 'Relationship');
        link.setAttribute('Type', part.relationship);
        link.setAttribute('Id', 'rId' + crypto.randomUUID());
        link.setAttribute('Target', path);
        rels.append(link);
        const type = types.ownerDocument.createElementNS(types.namespaceURI, 'Override');
        type.setAttribute('PartName', '/' + path);
        type.setAttribute('ContentType', part.contentType);
        types.append(type);
      }
    }
  }
  if (types) {
    saveXml('_rels/.rels', rels);
    saveXml('[Content_Types].xml', types);
  }
  const result = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: file.type },
    ({ percent }) => options.progress(percent / 100));
  options.signal.throwIfAborted();
  return result;
}

export function extract(file) {
  return /\.pdf$/i.test(file.name) ? pdfProperties(file) : officeProperties(file);
}

export function write(file, fields, options) {
  return /\.pdf$/i.test(file.name) ? pdfProperties(file, fields, options) : officeProperties(file, fields, options);
}
