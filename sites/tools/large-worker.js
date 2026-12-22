// 只保留每一块的字节范围、起始行号和累计匹配数。翻页时按需重读。
const CHUNK = 2 * 1024 * 1024;
const MAX_LINE = 16 * 1024 * 1024;
const PAGE = 50;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
let file, isJson, arrayFile, query, index, cancelled, compiledRegex, lowerTerm;

function decode(bytes, start, first) {
  try {
    const text = decoder.decode(bytes);
    return start === 0 ? text.replace(/^\uFEFF/, '') : text;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error('第 ' + first + ' 行起的文件块无法按 UTF-8 解码。');
  }
}

// JSON 数组按最外层分隔符切块。只在完整元素上解码和校验，保留原始数字。
function arrayBlock(bytes, start, first) {
  const eof = start + bytes.length === file.size;
  let from = 0, used = 0, depth = 0, quoted = false, closed = false;
  const items = [];
  if (start === 0) {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) from = 3;
    while ([32, 9, 10, 13].includes(bytes[from])) from++;
    if (String.fromCharCode(bytes[from++]) !== '[') throw new Error('大文件 JSON 需以数组开头。每行一条记录的文件请用 .jsonl 后缀。');
  }
  for (let i = from; i < bytes.length; i++) {
    const c = String.fromCharCode(bytes[i]);
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '[' || c === '{') depth++;
    else if (!depth && (c === ',' || c === ']')) {
      closed = c === ']';
      if (closed && !eof) break;
      const number = first + items.length;
      const item = decode(bytes.subarray(from, i), start + from, number);
      if (!(closed && number === 1 && /^[ \t\r\n]*$/.test(item))) {
        try {
          JSON.parse(item);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          throw new Error('数组第 ' + number + ' 项无效 · ' + error.message);
        }
        items.push(item.trim().replace(/[\r\n]/g, ' '));
      }
      from = used = i + 1;
      if (closed) {
        if (!bytes.subarray(from).every(b => [32, 9, 10, 13].includes(b))) throw new Error('数组结束后仍有多余内容。');
        used = bytes.length;
        break;
      }
    } else if (c === ']' || c === '}') depth--;
  }
  if (eof && !closed) throw new Error('JSON 数组未正确结束。');
  return { end: start + used, text: items.join('\n') };
}

// 按完整记录的字节位置对齐。下次只重读未完成的那条记录。
async function readBlock(start, first) {
  for (let size = CHUNK; size <= MAX_LINE; size *= 2) {
    const bytes = new Uint8Array(await file.slice(start, start + size).arrayBuffer());
    if (arrayFile) {
      const block = arrayBlock(bytes, start, first);
      if (block.end > start) return block;
      continue;
    }
    const length = start + bytes.length === file.size ? bytes.length : bytes.lastIndexOf(10) + 1;
    if (length) {
      return { end: start + length, text: decode(bytes.subarray(0, length), start, first) };
    }
  }
  throw new Error('第 ' + first + (arrayFile ? ' 项' : ' 行') + '超过 16 MiB 限制，已停止读取。');
}

// 提取字段时保留数值字面量，避免长 ID 和高精度小数被舍入。
function keepNumbers(key, value, context) {
  return typeof value === 'number' ? JSON.rawJSON(context.source) : value;
}

function prepareQuery(q) {
  compiledRegex = null;
  lowerTerm = '';
  if (q.mode === 'contains' && q.term) {
    if (q.regex) {
      try {
        compiledRegex = new RegExp(q.term, q.caseSensitive ? 'u' : 'iu');
      } catch (error) {
        throw new Error('正则表达式无效：' + error.message);
      }
    } else if (!q.caseSensitive) {
      lowerTerm = q.term.toLowerCase();
    }
  }
}

function matchesContains(raw) {
  if (!query.term) return true;
  if (compiledRegex) return compiledRegex.test(raw);
  if (query.caseSensitive) return raw.includes(query.term);
  return raw.toLowerCase().includes(lowerTerm);
}

function* rows(text, first, stats, fields = []) {
  let line = first;
  const needValues = fields.length || query.mode === 'field';
  for (let pos = 0; pos < text.length; line++) {
    let end = text.indexOf('\n', pos);
    if (end === -1) end = text.length;
    const raw = text.slice(pos, text[end - 1] === '\r' ? end - 1 : end);
    pos = end + 1;
    let value, issue = '';
    if (isJson && (!arrayFile || needValues)) {
      try {
        value = needValues ? JSON.parse(raw, keepNumbers) : JSON.parse(raw);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        issue = raw.trim() ? error.message : 'JSONL 不允许空行';
      }
    }
    if (stats) {
      stats.total++;
      if (issue) stats.errors++;
    }
    if (query.mode === 'contains' && !matchesContains(raw)) continue;
    if (query.mode === 'errors' && !issue) continue;
    if (query.mode === 'valid' && issue) continue;
    if (query.mode === 'field') {
      if (issue || !value || typeof value !== 'object' || Array.isArray(value) ||
          JSON.isRawJSON(value) || !Object.hasOwn(value, query.key)) continue;
      const part = value[query.key];
      const strPart = typeof part === 'string' ? part : JSON.stringify(part);
      if (query.caseSensitive ? strPart !== query.term : strPart.toLowerCase() !== query.term.toLowerCase()) continue;
    }
    if (stats) {
      stats.matches++;
      if (issue) stats.invalid++;
    }
    if (fields.length) {
      if (issue || !value || typeof value !== 'object' || Array.isArray(value) || JSON.isRawJSON(value)) {
        throw new Error('第 ' + line + ' 行不是 JSON 对象，无法提取字段。');
      }
      const result = Object.create(null);
      for (const key of fields) if (Object.hasOwn(value, key)) result[key] = value[key];
      yield { raw: JSON.stringify(result), line };
    } else {
      yield { raw, line, issue };
    }
  }
}

function preview({ line, raw, issue }) {
  return { line, raw: raw.length > 4096 ? raw.slice(0, 4096) + '…（预览截断）' : raw, issue };
}

async function scan(data) {
  file = data.file;
  isJson = data.isJson;
  arrayFile = isJson && file.name.toLowerCase().endsWith('.json');
  query = data.query;
  prepareQuery(query);
  index = [];
  const stats = { total: 0, matches: 0, errors: 0, invalid: 0 };
  const entries = [];
  let start = 0, last = -Infinity;
  while (start < file.size) {
    const first = stats.total + 1;
    const before = stats.matches;
    const { end, text } = await readBlock(start, first);
    if (cancelled) return;
    for (const row of rows(text, first, stats)) {
      if (entries.length < PAGE) entries.push(preview(row));
    }
    if (stats.matches > before) index.push({ start, end, first, before, after: stats.matches });
    start = end;
    if (performance.now() - last > 120) {
      postMessage({ type: 'progress', bytes: end, stats, entries: last < 0 ? entries : undefined });
      last = performance.now();
    }
  }
  postMessage({ type: 'done', stats, entries, pageSize: PAGE });
}

async function readIndexed(block) {
  const bytes = new Uint8Array(await file.slice(block.start, block.end).arrayBuffer());
  return arrayFile ? arrayBlock(bytes, block.start, block.first).text : decode(bytes, block.start, block.first);
}

async function page(number) {
  const offset = (number - 1) * PAGE;
  const entries = [];
  for (const block of index) {
    if (block.after <= offset) continue;
    if (entries.length === PAGE || cancelled) break;
    let n = block.before;
    for (const row of rows(await readIndexed(block), block.first)) {
      if (n++ < offset) continue;
      entries.push(preview(row));
      if (entries.length === PAGE) break;
    }
  }
  if (!cancelled) postMessage({ type: 'page', number, entries });
}

async function save({ handle, fields, split, extension }) {
  let stream, directory, count = 0, parts = 0, last = -Infinity;
  const ext = extension || (isJson ? 'jsonl' : 'txt');
  try {
    if (split) {
      directory = await handle.getDirectoryHandle('export-' + crypto.randomUUID(), { create: true });
    }
    for (const block of index) {
      if (cancelled) return;
      const text = await readIndexed(block);
      let buffer = '';
      for (const row of rows(text, block.first, null, fields)) {
        if (cancelled) return;
        if (!stream) {
          const name = 'part-' + String(parts + 1).padStart(5, '0') + '.' + ext;
          const dest = split ? await directory.getFileHandle(name, { create: true }) : handle;
          stream = await dest.createWritable();
        }
        buffer += row.raw + '\n';
        count++;
        if (split && count % split === 0) {
          await stream.write(buffer);
          if (cancelled) return;
          await stream.close();
          stream = null;
          buffer = '';
          parts++;
        }
      }
      if (buffer) await stream.write(buffer);
      if (performance.now() - last > 120) {
        postMessage({ type: 'saving', bytes: block.end, count, parts });
        last = performance.now();
      }
    }
    if (cancelled) return;
    if (stream) {
      await stream.close();
      stream = null;
      parts++;
    }
    postMessage({ type: 'saved', count, parts, name: split ? directory.name : handle.name });
  } finally {
    if (stream) await stream.abort();
  }
}

self.onmessage = async ({ data }) => {
  if (data.type === 'cancel') {
    cancelled = true;
    return;
  }
  cancelled = false;
  try {
    if ((data.query?.mode === 'field' || data.fields?.length) && !JSON.rawJSON) {
      throw new Error('当前浏览器无法无损处理数值字段，请升级浏览器。');
    }
    if (data.type === 'scan') await scan(data);
    if (data.type === 'page') await page(data.number);
    if (data.type === 'save') await save(data);
    if (cancelled) postMessage({ type: 'cancelled' });
  } catch (error) {
    postMessage({ type: 'error', message: error.message });
  }
};
