// 零依赖、防 XSS、支持 GFM 的 Markdown 块级解析器与安全渲染器。
// 每个块携带 1-based lineStart/lineEnd，便于大文档渐进渲染、同步滚动和渲染态差异高亮。

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…',
  laquo: '«', raquo: '»', times: '×', divide: '÷', plusmn: '±', middot: '·'
};

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeHtmlEntities(str) {
  return str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, body) => {
    if (body[0] === '#') {
      const num = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (Number.isFinite(num) && num > 0 && num <= 0x10ffff) {
        try { return String.fromCodePoint(num); } catch { return full; }
      }
      return full;
    }
    const lower = body.toLowerCase();
    return Object.hasOwn(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : full;
  });
}

/**
 * 严格清洗链接和图片地址，拦截 javascript:/vbscript:/data: 等潜在 XSS 协议。
 */
export function sanitizeUrl(rawUrl, isImage = false) {
  const cleaned = decodeHtmlEntities(String(rawUrl || ''))
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .trim();
  if (!cleaned) return { ok: false, external: false, url: '' };

  if (isImage && /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/i.test(cleaned)) {
    return { ok: true, external: false, url: cleaned.replace(/\s+/g, '') };
  }
  if (/^https?:\/\//i.test(cleaned)) {
    return { ok: true, external: true, url: cleaned };
  }
  if (!isImage && /^mailto:/i.test(cleaned)) {
    return { ok: true, external: true, url: cleaned };
  }
  if (cleaned.startsWith('#') || cleaned.startsWith('/') || cleaned.startsWith('./') || cleaned.startsWith('../')) {
    if (cleaned.startsWith('//')) return { ok: false, external: false, url: '' };
    return { ok: true, external: false, url: cleaned };
  }
  // 相对路径（首个 / ? # 之前不含冒号）
  const colon = cleaned.indexOf(':');
  const slash = cleaned.search(/[/?#]/);
  if (colon === -1 || (slash !== -1 && slash < colon)) {
    return { ok: true, external: false, url: cleaned };
  }
  return { ok: false, external: false, url: '' };
}

function slugify(text, used) {
  const base = text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-') || 'section';
  let slug = 'md-h-' + base;
  let n = 2;
  while (used.has(slug)) slug = 'md-h-' + base + '-' + n++;
  used.add(slug);
  return slug;
}

// 轻量词法高亮（纯静态 class，符合严格 style-src 'self' CSP）
const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
  'delete', 'do', 'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn', 'for',
  'from', 'func', 'function', 'go', 'if', 'impl', 'import', 'in', 'interface', 'let', 'match',
  'mut', 'new', 'nil', 'None', 'null', 'of', 'package', 'private', 'pub', 'public', 'raise',
  'return', 'self', 'static', 'struct', 'super', 'switch', 'this', 'throw', 'true', 'True',
  'False', 'try', 'type', 'typeof', 'undefined', 'use', 'var', 'void', 'while', 'with', 'yield',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'JOIN', 'LEFT', 'RIGHT',
  'INNER', 'GROUP', 'ORDER', 'BY', 'LIMIT', 'AS', 'AND', 'OR', 'NOT', 'CREATE', 'TABLE', 'VALUES',
  'select', 'from', 'where', 'insert', 'into', 'update', 'delete', 'join', 'group', 'order', 'by', 'limit'
]);

export function highlightCode(code, lang) {
  const l = (lang || '').toLowerCase().trim();
  // 超长代码块跳过词法着色保证大文档瞬时渲染
  if (!l || code.length > 30000) return escapeHtml(code);

  if (l === 'json' || l === 'jsonl') {
    const tokenRe = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = tokenRe.exec(code)) !== null) {
      if (m.index > last) out += escapeHtml(code.slice(last, m.index));
      if (m[1]) {
        if (m[2]) out += '<span class="tok-key">' + escapeHtml(m[1]) + '</span>' + escapeHtml(m[2]);
        else out += '<span class="tok-str">' + escapeHtml(m[1]) + '</span>';
      } else if (m[3]) {
        out += '<span class="tok-kw">' + escapeHtml(m[3]) + '</span>';
      } else {
        out += '<span class="tok-num">' + escapeHtml(m[0]) + '</span>';
      }
      last = tokenRe.lastIndex;
    }
    if (last < code.length) out += escapeHtml(code.slice(last));
    return out;
  }

  const supported = new Set([
    'js', 'javascript', 'ts', 'typescript', 'jsx', 'tsx', 'mjs', 'cjs',
    'py', 'python', 'sh', 'bash', 'zsh', 'shell', 'sql', 'css', 'go', 'rust', 'rs',
    'java', 'c', 'cpp', 'cc', 'h', 'yaml', 'yml', 'toml', 'html', 'xml'
  ]);
  if (!supported.has(l)) return escapeHtml(code);

  if (l === 'html' || l === 'xml') {
    const re = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][\w:-]*)|(\s[A-Za-z_:][\w:.-]*)(?==)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(code)) !== null) {
      if (m.index > last) out += escapeHtml(code.slice(last, m.index));
      if (m[1]) out += '<span class="tok-com">' + escapeHtml(m[1]) + '</span>';
      else if (m[2]) out += '<span class="tok-tag">' + escapeHtml(m[2]) + '</span>';
      else if (m[3]) out += '<span class="tok-key">' + escapeHtml(m[3]) + '</span>';
      else if (m[4]) out += '<span class="tok-str">' + escapeHtml(m[4]) + '</span>';
      last = re.lastIndex;
    }
    if (last < code.length) out += escapeHtml(code.slice(last));
    return out;
  }

  const hashComment = ['py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml'].includes(l);
  const re = hashComment
    ? /(#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(0x[\da-fA-F]+|\d+(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b/g
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|--[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(0x[\da-fA-F]+|\d+(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b/g;

  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(code)) !== null) {
    if (m.index > last) out += escapeHtml(code.slice(last, m.index));
    if (m[1]) out += '<span class="tok-com">' + escapeHtml(m[1]) + '</span>';
    else if (m[2]) out += '<span class="tok-str">' + escapeHtml(m[2]) + '</span>';
    else if (m[3]) out += '<span class="tok-num">' + escapeHtml(m[3]) + '</span>';
    else if (m[4] && KEYWORDS.has(m[4])) out += '<span class="tok-kw">' + escapeHtml(m[4]) + '</span>';
    else out += escapeHtml(m[0]);
    last = re.lastIndex;
  }
  if (last < code.length) out += escapeHtml(code.slice(last));
  return out;
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  let inCode = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length && s[i + 1] === '|' && !inCode) {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (s[i + ticks] === '`') ticks++;
      if (!inCode) inCode = ticks;
      else if (inCode === ticks) inCode = 0;
      cur += s.slice(i, i + ticks);
      i += ticks - 1;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableDelimiter(line) {
  if (!line || !line.includes('|') && !/^\s*:?-{3,}:?\s*$/.test(line)) return null;
  const cells = splitTableRow(line);
  if (!cells.length) return null;
  const aligns = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    aligns.push(left && right ? 'center' : right ? 'right' : left ? 'left' : '');
  }
  return aligns;
}

function isHorizontalRule(line) {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function parseFenceOpen(line) {
  const m = line.match(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/);
  if (!m) return null;
  const fence = m[1];
  const info = m[2].trim();
  if (fence[0] === '`' && info.includes('`')) return null;
  return { char: fence[0], len: fence.length, lang: info.split(/\s+/)[0] || '' };
}

function isListStart(line) {
  return /^( {0,12})([-*+]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(line);
}

function parseBlockSlice(lines, baseLine, refs, footnotes, headings, usedSlugs) {
  const blocks = [];
  let i = 0;
  const n = lines.length;

  while (i < n) {
    const line = lines[i];

    // 空行
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    // 围栏代码块
    const fence = parseFenceOpen(line);
    if (fence) {
      const startLine = baseLine + i;
      i++;
      const body = [];
      const closeRe = new RegExp('^ {0,3}' + fence.char + '{' + fence.len + ',}\\s*$');
      while (i < n && !closeRe.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      if (i < n) i++;
      blocks.push({
        type: 'code',
        lang: fence.lang,
        code: body.join('\n'),
        lineStart: startLine,
        lineEnd: baseLine + i - 1
      });
      continue;
    }

    // ATX 标题
    const atx = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/);
    if (atx) {
      const level = atx[1].length;
      const text = (atx[2] || '').trim();
      const id = slugify(text, usedSlugs);
      const lineNum = baseLine + i;
      headings.push({ level, text, id, line: lineNum });
      blocks.push({ type: 'heading', level, text, id, lineStart: lineNum, lineEnd: lineNum });
      i++;
      continue;
    }

    // 分隔线
    if (isHorizontalRule(line)) {
      const lineNum = baseLine + i;
      blocks.push({ type: 'hr', lineStart: lineNum, lineEnd: lineNum });
      i++;
      continue;
    }

    // 引用块（含 GitHub Alerts）
    if (/^ {0,3}>/.test(line)) {
      const startLine = baseLine + i;
      const inner = [];
      while (i < n && (/^ {0,3}>/.test(lines[i]) || (inner.length && lines[i].trim() !== '' && !parseFenceOpen(lines[i]) && !isHorizontalRule(lines[i])))) {
        inner.push(lines[i].replace(/^ {0,3}> ?/, ''));
        i++;
      }
      const endLine = baseLine + i - 1;
      let alert = null;
      if (inner.length) {
        const alertMatch = inner[0].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i);
        if (alertMatch) {
          alert = alertMatch[1].toLowerCase();
          inner.shift();
        }
      }
      const children = parseBlockSlice(inner, startLine + (alert ? 1 : 0), refs, footnotes, headings, usedSlugs);
      blocks.push({ type: 'blockquote', alert, children, lineStart: startLine, lineEnd: endLine });
      continue;
    }

    // GFM 表格
    if (i + 1 < n && line.includes('|')) {
      const aligns = parseTableDelimiter(lines[i + 1]);
      const headers = aligns ? splitTableRow(line) : null;
      if (aligns && headers && headers.length === aligns.length) {
        const startLine = baseLine + i;
        i += 2;
        const rows = [];
        while (i < n && lines[i].trim() !== '' && lines[i].includes('|') && !parseFenceOpen(lines[i])) {
          const row = splitTableRow(lines[i]);
          while (row.length < aligns.length) row.push('');
          rows.push(row.slice(0, aligns.length));
          i++;
        }
        blocks.push({
          type: 'table',
          aligns,
          headers,
          rows,
          lineStart: startLine,
          lineEnd: baseLine + i - 1
        });
        continue;
      }
    }

    // 列表（支持嵌套与任务列表）
    const listMatch = isListStart(line);
    if (listMatch) {
      const startIdx = i;
      const startLine = baseLine + i;
      const { list, nextIndex } = parseList(lines, startIdx, baseLine, refs, footnotes, headings, usedSlugs);
      i = nextIndex;
      list.lineStart = startLine;
      list.lineEnd = baseLine + i - 1;
      blocks.push(list);
      continue;
    }

    // 缩进代码块（4 空格或 Tab）
    if (/^(?: {4}|\t)/.test(line)) {
      const startLine = baseLine + i;
      const codeLines = [];
      while (i < n && (/^(?: {4}|\t)/.test(lines[i]) || /^\s*$/.test(lines[i]))) {
        codeLines.push(lines[i].replace(/^(?: {4}|\t)/, ''));
        i++;
      }
      while (codeLines.length && codeLines[codeLines.length - 1] === '') codeLines.pop();
      blocks.push({
        type: 'code',
        lang: '',
        code: codeLines.join('\n'),
        lineStart: startLine,
        lineEnd: baseLine + i - 1
      });
      continue;
    }

    // 段落 / Setext 标题
    const startLine = baseLine + i;
    const paraLines = [line];
    i++;
    let setextLevel = 0;
    while (i < n) {
      const next = lines[i];
      if (/^\s*$/.test(next)) break;
      // Setext 标题下划线
      if (/^ {0,3}(=+|-+)\s*$/.test(next) && paraLines.length === 1) {
        setextLevel = next.trim()[0] === '=' ? 1 : 2;
        i++;
        break;
      }
      if (
        parseFenceOpen(next) ||
        /^ {0,3}#{1,6}(?:[ \t]|$)/.test(next) ||
        /^ {0,3}>/.test(next) ||
        isHorizontalRule(next) ||
        isListStart(next)
      ) break;
      // 若下一行是表格分隔行，则当前最后一行留给表格
      if (i + 1 < n && next.includes('|') && parseTableDelimiter(lines[i + 1])) break;
      paraLines.push(next);
      i++;
    }

    if (setextLevel) {
      const text = paraLines[0].trim();
      const id = slugify(text, usedSlugs);
      headings.push({ level: setextLevel, text, id, line: startLine });
      blocks.push({ type: 'heading', level: setextLevel, text, id, lineStart: startLine, lineEnd: baseLine + i - 1 });
    } else {
      blocks.push({
        type: 'paragraph',
        text: paraLines.join('\n').trim(),
        lineStart: startLine,
        lineEnd: baseLine + i - 1
      });
    }
  }

  return blocks;
}

function parseList(lines, startIdx, baseLine, refs, footnotes, headings, usedSlugs) {
  const firstMatch = isListStart(lines[startIdx]);
  const baseIndent = firstMatch[1].length;
  const ordered = /\d/.test(firstMatch[2]);
  const startNum = ordered ? parseInt(firstMatch[2], 10) : 1;
  const items = [];
  let i = startIdx;
  const n = lines.length;

  while (i < n) {
    const m = isListStart(lines[i]);
    if (!m) break;
    const indent = m[1].length;
    const itemOrdered = /\d/.test(m[2]);
    if (indent < baseIndent) break;
    if (indent === baseIndent && itemOrdered !== ordered) break;

    if (indent > baseIndent) {
      // 嵌套到上一项的子列表
      if (items.length) {
        const sub = parseList(lines, i, baseLine, refs, footnotes, headings, usedSlugs);
        items[items.length - 1].sublists.push(sub.list);
        i = sub.nextIndex;
        continue;
      }
      break;
    }

    const itemLine = baseLine + i;
    let firstText = lines[i].slice(m[0].length);
    let task = null;
    const taskMatch = firstText.match(/^\[([ xX])\](?:\s+|$)/);
    if (taskMatch) {
      task = taskMatch[1].toLowerCase() === 'x';
      firstText = firstText.slice(taskMatch[0].length);
    }

    const textLines = [firstText];
    const sublists = [];
    i++;

    while (i < n) {
      if (/^\s*$/.test(lines[i])) {
        // 仅当空行后继续属于本列表时才跳过
        let look = i + 1;
        while (look < n && /^\s*$/.test(lines[look])) look++;
        if (look >= n) break;
        const nextM = isListStart(lines[look]);
        const nextIndent = (lines[look].match(/^ */) || [''])[0].length;
        if (nextM && nextM[1].length === baseIndent && /\d/.test(nextM[2]) === ordered) {
          i = look;
          break;
        }
        if (nextIndent > baseIndent) {
          i = look;
          continue;
        }
        break;
      }

      const nextM = isListStart(lines[i]);
      if (nextM) {
        if (nextM[1].length > baseIndent) {
          const sub = parseList(lines, i, baseLine, refs, footnotes, headings, usedSlugs);
          sublists.push(sub.list);
          i = sub.nextIndex;
          continue;
        }
        break;
      }

      if (parseFenceOpen(lines[i]) || /^ {0,3}#{1,6}(?:[ \t]|$)/.test(lines[i]) || isHorizontalRule(lines[i])) {
        break;
      }

      const contIndent = (lines[i].match(/^ */) || [''])[0].length;
      if (contIndent >= baseIndent + 2 || contIndent > baseIndent) {
        textLines.push(lines[i].slice(Math.min(contIndent, baseIndent + 2)));
        i++;
      } else {
        // 惰性续行
        textLines.push(lines[i].trim());
        i++;
      }
    }

    items.push({
      text: textLines.join('\n').trim(),
      task,
      sublists,
      lineStart: itemLine,
      lineEnd: baseLine + i - 1
    });
  }

  return {
    list: { type: 'list', ordered, start: startNum, items },
    nextIndex: i
  };
}

/**
 * 预处理引用链接定义与脚注定义（忽略围栏代码块内部）。
 */
function extractDefinitions(rawLines) {
  const refs = new Map();
  const footnotes = new Map();
  const cleaned = [];
  let inFence = null;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (inFence) {
      cleaned.push(line);
      const closeRe = new RegExp('^ {0,3}' + inFence.char + '{' + inFence.len + ',}\\s*$');
      if (closeRe.test(line)) inFence = null;
      continue;
    }
    const fence = parseFenceOpen(line);
    if (fence) {
      inFence = fence;
      cleaned.push(line);
      continue;
    }
    // 脚注定义 [^id]: text
    const fnMatch = line.match(/^ {0,3}\[\^([^\]]+)\]:[ \t]+(.*)$/);
    if (fnMatch) {
      const id = fnMatch[1].trim();
      const body = [fnMatch[2]];
      cleaned.push('');
      while (i + 1 < rawLines.length && /^(?: {2,}|\t)\S/.test(rawLines[i + 1])) {
        i++;
        body.push(rawLines[i].trim());
        cleaned.push('');
      }
      footnotes.set(id, body.join(' '));
      continue;
    }
    // 引用链接定义 [label]: url "title"
    const refMatch = line.match(/^ {0,3}\[([^\]]+)\]:[ \t]+<?([^>\s]+)>?(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*$/);
    if (refMatch && !refMatch[1].startsWith('^')) {
      const key = refMatch[1].trim().toLowerCase().replace(/\s+/g, ' ');
      if (!refs.has(key)) {
        refs.set(key, {
          url: refMatch[2],
          title: refMatch[3] || refMatch[4] || refMatch[5] || ''
        });
      }
      cleaned.push('');
      continue;
    }
    cleaned.push(line);
  }
  return { cleaned, refs, footnotes };
}

/**
 * 解析整篇 Markdown 为块级 AST、标题目录和引用表。
 */
export function parseMarkdown(source) {
  const normalized = String(source || '').replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');
  const { cleaned, refs, footnotes } = extractDefinitions(rawLines);
  const headings = [];
  const usedSlugs = new Set();
  const blocks = parseBlockSlice(cleaned, 1, refs, footnotes, headings, usedSlugs);
  const usedFootnotes = [];
  return {
    blocks,
    headings,
    refs,
    footnotes,
    usedFootnotes,
    lineCount: rawLines.length
  };
}

function findMatchingBracket(str, start) {
  let depth = 0;
  for (let i = start; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '`') {
      let ticks = 1;
      while (str[i + ticks] === '`') ticks++;
      const close = str.indexOf('`'.repeat(ticks), i + ticks);
      if (close !== -1) { i = close + ticks - 1; continue; }
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseLinkDest(str, openParen) {
  let i = openParen + 1;
  while (i < str.length && (str[i] === ' ' || str[i] === '\t')) i++;
  let url = '';
  if (str[i] === '<') {
    const end = str.indexOf('>', i + 1);
    if (end === -1) return null;
    url = str.slice(i + 1, end);
    i = end + 1;
  } else {
    let depth = 0;
    const start = i;
    while (i < str.length) {
      const ch = str[i];
      if (ch === '\\' && i + 1 < str.length) { i += 2; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') {
        if (depth === 0) break;
        depth--;
      } else if (ch === ' ' || ch === '\t' || ch === '\n') break;
      i++;
    }
    url = str.slice(start, i);
  }
  while (i < str.length && (str[i] === ' ' || str[i] === '\t')) i++;
  let title = '';
  if (str[i] === '"' || str[i] === "'") {
    const quote = str[i++];
    const start = i;
    while (i < str.length && str[i] !== quote) {
      if (str[i] === '\\') i++;
      i++;
    }
    if (i >= str.length) return null;
    title = str.slice(start, i);
    i++;
    while (i < str.length && (str[i] === ' ' || str[i] === '\t')) i++;
  }
  if (str[i] !== ')') return null;
  return { url: url.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1'), title, end: i };
}

function renderImageHtml(alt, rawUrl, title) {
  const safe = sanitizeUrl(rawUrl, true);
  const altEsc = escapeHtml(alt || '图片');
  const titleAttr = title ? ' title="' + escapeHtml(title) + '"' : '';
  if (!safe.ok) {
    return '<span class="md-blocked-img">[已拦截不安全图片：' + altEsc + ']</span>';
  }
  if (safe.external) {
    return '<span class="md-ext-img">' +
      '<span class="md-ext-img-label">图片：' + altEsc + '</span>' +
      '<a href="' + escapeHtml(safe.url) + '" target="_blank" rel="noopener noreferrer">查看外部原图 ↗</a>' +
      '</span>';
  }
  return '<img src="' + escapeHtml(safe.url) + '" alt="' + altEsc + '"' + titleAttr + ' loading="lazy">';
}

function renderLinkHtml(labelHtml, rawUrl, title) {
  const safe = sanitizeUrl(rawUrl, false);
  if (!safe.ok) return '<span class="md-blocked-link">' + labelHtml + '</span>';
  const titleAttr = title ? ' title="' + escapeHtml(title) + '"' : '';
  const externalAttrs = safe.external ? ' target="_blank" rel="noopener noreferrer"' : '';
  return '<a href="' + escapeHtml(safe.url) + '"' + titleAttr + externalAttrs + '>' + labelHtml + '</a>';
}

/**
 * 线性扫描内联 Markdown 语法，避免灾难性正则回溯，并严格拦截原始 HTML / XSS。
 */
export function renderInline(text, ctx, depth = 0) {
  if (!text) return '';
  if (depth > 8) return escapeHtml(text);
  let out = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    // 反斜杠转义与硬换行
    if (ch === '\\' && i + 1 < n) {
      const next = text[i + 1];
      if (next === '\n') {
        out += '<br>';
        i += 2;
        continue;
      }
      if (/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(next)) {
        out += escapeHtml(next);
        i += 2;
        continue;
      }
    }

    // 换行（行尾两个以上空格生成硬换行）
    if (ch === '\n') {
      out += '<br>';
      i++;
      continue;
    }

    // 行内代码（支持多反引号）
    if (ch === '`') {
      let ticks = 1;
      while (text[i + ticks] === '`') ticks++;
      const delim = '`'.repeat(ticks);
      let close = text.indexOf(delim, i + ticks);
      while (close !== -1 && (text[close - 1] === '`' || text[close + ticks] === '`')) {
        close = text.indexOf(delim, close + 1);
      }
      if (close !== -1) {
        let content = text.slice(i + ticks, close).replace(/\n/g, ' ');
        if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '') {
          content = content.slice(1, -1);
        }
        out += '<code>' + escapeHtml(content) + '</code>';
        i = close + ticks;
        continue;
      }
      out += delim;
      i += ticks;
      continue;
    }

    // 图片 ![alt](url) 或 ![alt][ref]
    if (ch === '!' && text[i + 1] === '[') {
      const closeBracket = findMatchingBracket(text, i + 1);
      if (closeBracket !== -1) {
        const alt = text.slice(i + 2, closeBracket);
        if (text[closeBracket + 1] === '(') {
          const dest = parseLinkDest(text, closeBracket + 1);
          if (dest) {
            out += renderImageHtml(alt, dest.url, dest.title);
            i = dest.end + 1;
            continue;
          }
        } else if (text[closeBracket + 1] === '[') {
          const refClose = text.indexOf(']', closeBracket + 2);
          if (refClose !== -1) {
            const refKey = (text.slice(closeBracket + 2, refClose) || alt).trim().toLowerCase().replace(/\s+/g, ' ');
            const ref = ctx?.refs?.get(refKey);
            if (ref) {
              out += renderImageHtml(alt, ref.url, ref.title);
              i = refClose + 1;
              continue;
            }
          }
        }
      }
    }

    // 脚注引用 [^id] 与链接 [text](url) / [text][ref]
    if (ch === '[') {
      if (text[i + 1] === '^') {
        const close = text.indexOf(']', i + 2);
        if (close !== -1) {
          const id = text.slice(i + 2, close).trim();
          if (ctx?.footnotes?.has(id)) {
            let fnNum = ctx.usedFootnotes.indexOf(id) + 1;
            if (!fnNum) {
              ctx.usedFootnotes.push(id);
              fnNum = ctx.usedFootnotes.length;
            }
            out += '<sup class="md-fn-ref"><a href="#md-fn-' + fnNum + '">[' + fnNum + ']</a></sup>';
            i = close + 1;
            continue;
          }
        }
      }
      const closeBracket = findMatchingBracket(text, i);
      if (closeBracket !== -1) {
        const label = text.slice(i + 1, closeBracket);
        if (text[closeBracket + 1] === '(') {
          const dest = parseLinkDest(text, closeBracket + 1);
          if (dest) {
            out += renderLinkHtml(renderInline(label, ctx, depth + 1), dest.url, dest.title);
            i = dest.end + 1;
            continue;
          }
        } else if (text[closeBracket + 1] === '[') {
          const refClose = text.indexOf(']', closeBracket + 2);
          if (refClose !== -1) {
            const refKey = (text.slice(closeBracket + 2, refClose) || label).trim().toLowerCase().replace(/\s+/g, ' ');
            const ref = ctx?.refs?.get(refKey);
            if (ref) {
              out += renderLinkHtml(renderInline(label, ctx, depth + 1), ref.url, ref.title);
              i = refClose + 1;
              continue;
            }
          }
        } else {
          const refKey = label.trim().toLowerCase().replace(/\s+/g, ' ');
          const ref = ctx?.refs?.get(refKey);
          if (ref) {
            out += renderLinkHtml(renderInline(label, ctx, depth + 1), ref.url, ref.title);
            i = closeBracket + 1;
            continue;
          }
        }
      }
    }

    // 尖括号自动链接与少量安全内联标签（其余 HTML 一律转义防 XSS）
    if (ch === '<') {
      const rest = text.slice(i);
      const autoUrl = rest.match(/^<(https?:\/\/[^\s<>]+)>/i);
      if (autoUrl) {
        out += renderLinkHtml(escapeHtml(autoUrl[1]), autoUrl[1], '');
        i += autoUrl[0].length;
        continue;
      }
      const autoMail = rest.match(/^<([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/);
      if (autoMail) {
        out += renderLinkHtml(escapeHtml(autoMail[1]), 'mailto:' + autoMail[1], '');
        i += autoMail[0].length;
        continue;
      }
      const brTag = rest.match(/^<br\s*\/?>/i);
      if (brTag) {
        out += '<br>';
        i += brTag[0].length;
        continue;
      }
      const safeInlineTag = rest.match(/^<(kbd|sub|sup)>([^<>]{1,120})<\/\1>/i);
      if (safeInlineTag) {
        const tag = safeInlineTag[1].toLowerCase();
        out += '<' + tag + '>' + escapeHtml(safeInlineTag[2]) + '</' + tag + '>';
        i += safeInlineTag[0].length;
        continue;
      }
      out += '&lt;';
      i++;
      continue;
    }

    // GFM 裸网址自动链接
    if ((ch === 'h' || ch === 'H') && (i === 0 || /[\s(（[【]/.test(text[i - 1]))) {
      const bare = text.slice(i).match(/^https?:\/\/[^\s<>"'`）)】]+/i);
      if (bare) {
        let url = bare[0];
        while (/[.,;:!?]$/.test(url)) url = url.slice(0, -1);
        out += renderLinkHtml(escapeHtml(url), url, '');
        i += url.length;
        continue;
      }
    }

    // 删除线 ~~...~~
    if (ch === '~' && text[i + 1] === '~') {
      const close = text.indexOf('~~', i + 2);
      if (close !== -1 && close > i + 2) {
        out += '<del>' + renderInline(text.slice(i + 2, close), ctx, depth + 1) + '</del>';
        i = close + 2;
        continue;
      }
    }

    // 粗斜体 *** / ___、粗体 ** / __、斜体 * / _
    if (ch === '*' || ch === '_') {
      // 单词内部的下划线不作为斜体（如 foo_bar_baz）
      const prevIsWord = i > 0 && /[\p{L}\p{N}]/u.test(text[i - 1]);
      if (ch === '_' && prevIsWord) {
        out += '_';
        i++;
        continue;
      }
      let run = 1;
      while (text[i + run] === ch && run < 3) run++;
      if (run === 3) {
        const close = findClosingEmphasis(text, i + 3, ch, 3);
        if (close !== -1) {
          out += '<strong><em>' + renderInline(text.slice(i + 3, close), ctx, depth + 1) + '</em></strong>';
          i = close + 3;
          continue;
        }
      }
      if (run >= 2) {
        const close = findClosingEmphasis(text, i + 2, ch, 2);
        if (close !== -1) {
          out += '<strong>' + renderInline(text.slice(i + 2, close), ctx, depth + 1) + '</strong>';
          i = close + 2;
          continue;
        }
      }
      const close = findClosingEmphasis(text, i + 1, ch, 1);
      if (close !== -1) {
        out += '<em>' + renderInline(text.slice(i + 1, close), ctx, depth + 1) + '</em>';
        i = close + 1;
        continue;
      }
      out += ch;
      i++;
      continue;
    }

    if (ch === '&') {
      const ent = text.slice(i).match(/^&(#x[0-9a-f]+|#\d+|[a-z]+);/i);
      if (ent) {
        out += escapeHtml(decodeHtmlEntities(ent[0]));
        i += ent[0].length;
        continue;
      }
      out += '&amp;';
      i++;
      continue;
    }

    if (ch === '>') { out += '&gt;'; i++; continue; }
    if (ch === '"') { out += '&quot;'; i++; continue; }

    out += ch;
    i++;
  }

  return out;
}

function findClosingEmphasis(text, from, ch, count) {
  if (text[from] === ' ' || text[from] === '\t' || text[from] === '\n') return -1;
  const delim = ch.repeat(count);
  let pos = from;
  while (pos < text.length) {
    const idx = text.indexOf(delim, pos);
    if (idx === -1) return -1;
    if (idx === from) { pos = idx + 1; continue; }
    if (text[idx - 1] === '\\' || text[idx - 1] === ' ' || text[idx - 1] === '\t' || text[idx - 1] === '\n') {
      pos = idx + 1;
      continue;
    }
    if (ch === '_' && idx + count < text.length && /[\p{L}\p{N}]/u.test(text[idx + count])) {
      pos = idx + 1;
      continue;
    }
    return idx;
  }
  return -1;
}

const ALERT_TITLES = {
  note: '说明',
  tip: '提示',
  important: '重要',
  warning: '注意',
  caution: '警告'
};

function lineAttrs(block, extraClass = '') {
  const cls = extraClass ? ' class="' + extraClass + '"' : '';
  const data = block.lineStart
    ? ' data-line-start="' + block.lineStart + '" data-line-end="' + (block.lineEnd || block.lineStart) + '"'
    : '';
  return cls + data;
}

/**
 * 渲染单个块节点。diffClass 可选，用于渲染态对比高亮。
 */
export function renderBlock(block, ctx, diffClass = '') {
  switch (block.type) {
    case 'heading': {
      const tag = 'h' + block.level;
      return '<' + tag + ' id="' + escapeHtml(block.id) + '"' + lineAttrs(block, diffClass) + '>' +
        renderInline(block.text, ctx) + '</' + tag + '>';
    }
    case 'paragraph':
      return '<p' + lineAttrs(block, diffClass) + '>' + renderInline(block.text, ctx) + '</p>';
    case 'hr':
      return '<hr' + lineAttrs(block, diffClass) + '>';
    case 'code': {
      const langLabel = block.lang ? escapeHtml(block.lang) : '代码';
      const body = highlightCode(block.code, block.lang);
      const wrapClass = ['md-code-block', diffClass].filter(Boolean).join(' ');
      return '<div' + lineAttrs(block, wrapClass) + '>' +
        '<div class="md-code-head">' +
        '<span class="md-code-lang">' + langLabel + '</span>' +
        '<button type="button" class="md-code-copy">复制代码</button>' +
        '</div>' +
        '<pre><code>' + body + '</code></pre>' +
        '</div>';
    }
    case 'blockquote': {
      const inner = block.children.map(child => renderBlock(child, ctx)).join('\n');
      if (block.alert) {
        const cls = ['md-alert', 'md-alert-' + block.alert, diffClass].filter(Boolean).join(' ');
        const title = ALERT_TITLES[block.alert] || block.alert.toUpperCase();
        return '<div' + lineAttrs(block, cls) + '>' +
          '<div class="md-alert-title">' + escapeHtml(title) + '</div>' +
          inner + '</div>';
      }
      return '<blockquote' + lineAttrs(block, diffClass) + '>' + inner + '</blockquote>';
    }
    case 'table': {
      const wrapClass = ['md-table-wrap', diffClass].filter(Boolean).join(' ');
      const thead = '<thead><tr>' + block.headers.map((cell, idx) => {
        const align = block.aligns[idx] ? ' class="align-' + block.aligns[idx] + '"' : '';
        return '<th' + align + '>' + renderInline(cell, ctx) + '</th>';
      }).join('') + '</tr></thead>';
      const tbody = '<tbody>' + block.rows.map(row =>
        '<tr>' + row.map((cell, idx) => {
          const align = block.aligns[idx] ? ' class="align-' + block.aligns[idx] + '"' : '';
          return '<td' + align + '>' + renderInline(cell, ctx) + '</td>';
        }).join('') + '</tr>'
      ).join('') + '</tbody>';
      return '<div' + lineAttrs(block, wrapClass) + '><table>' + thead + tbody + '</table></div>';
    }
    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      const startAttr = block.ordered && block.start !== 1 ? ' start="' + block.start + '"' : '';
      const hasTasks = block.items.some(item => item.task !== null);
      const cls = [hasTasks ? 'md-task-list' : '', diffClass].filter(Boolean).join(' ');
      const body = block.items.map(item => {
        const itemCls = item.task !== null ? ' class="md-task-item"' : '';
        const box = item.task !== null
          ? '<input type="checkbox" disabled' + (item.task ? ' checked' : '') + ' aria-label="任务项"> '
          : '';
        const subs = item.sublists.map(sub => renderBlock(sub, ctx)).join('');
        return '<li' + itemCls + '>' + box + renderInline(item.text, ctx) + subs + '</li>';
      }).join('');
      return '<' + tag + startAttr + lineAttrs(block, cls) + '>' + body + '</' + tag + '>';
    }
    default:
      return '';
  }
}

export function renderFootnotes(ctx) {
  if (!ctx.usedFootnotes.length) return '';
  const items = ctx.usedFootnotes.map((id, idx) => {
    const content = ctx.footnotes.get(id) || '';
    return '<li id="md-fn-' + (idx + 1) + '">' + renderInline(content, ctx) + '</li>';
  }).join('');
  return '<div class="md-footnotes" role="region" aria-label="脚注"><hr><ol>' + items + '</ol></div>';
}

/**
 * 渲染完整 Markdown 为安全 HTML，同时返回标题目录与块统计。
 */
export function renderMarkdown(source) {
  const doc = parseMarkdown(source);
  const parts = doc.blocks.map(block => renderBlock(block, doc));
  const fnHtml = renderFootnotes(doc);
  if (fnHtml) parts.push(fnHtml);
  return {
    html: parts.join('\n'),
    headings: doc.headings,
    blockCount: doc.blocks.length
  };
}
