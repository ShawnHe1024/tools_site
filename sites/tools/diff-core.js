// 多格式内容对比核心：支持文本、JSON（无损语义/原文）、JSONL（按行语义/按字段匹配/原文）与 Markdown。
// 包含无损 JSON 解析器（保留大整数与精度）、前缀/后缀剪枝 + 有界 Myers 算法、词级行内差异和一致性判定。

const MYERS_MAX_D = 2500;
const INLINE_MAX_LEN = 4000;
const MAX_JSON_PATH_DIFFS = 500;

/**
 * 递归下降无损 JSON 解析器：保留数值原始字面量，避免长整数（如 9007199254740993）精度丢失。
 */
export function parseJsonLossless(source) {
  const s = String(source);
  const n = s.length;
  let i = 0;

  function skipWs() {
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  }

  function fail(msg) {
    throw new SyntaxError(msg + '（位置 ' + i + '）');
  }

  function parseString() {
    const start = i;
    i++; // '"'
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 34) { // '"'
        i++;
        const raw = s.slice(start, i);
        return { type: 'string', value: JSON.parse(raw), raw };
      }
      if (c === 92) { // '\\'
        i += 2;
        continue;
      }
      if (c < 0x20) fail('字符串包含非法控制字符');
      i++;
    }
    fail('字符串未闭合');
  }

  function parseNumber() {
    const start = i;
    if (s[i] === '-') i++;
    if (i >= n) fail('数值不完整');
    if (s[i] === '0') {
      i++;
      if (i < n && s[i] >= '0' && s[i] <= '9') fail('数值不能有前导零');
    } else if (s[i] >= '1' && s[i] <= '9') {
      while (i < n && s[i] >= '0' && s[i] <= '9') i++;
    } else {
      fail('无效数值');
    }
    if (s[i] === '.') {
      i++;
      if (!(s[i] >= '0' && s[i] <= '9')) fail('小数点后缺少数字');
      while (i < n && s[i] >= '0' && s[i] <= '9') i++;
    }
    if (s[i] === 'e' || s[i] === 'E') {
      i++;
      if (s[i] === '+' || s[i] === '-') i++;
      if (!(s[i] >= '0' && s[i] <= '9')) fail('指数缺少数字');
      while (i < n && s[i] >= '0' && s[i] <= '9') i++;
    }
    const raw = s.slice(start, i);
    return { type: 'number', raw, canonical: normalizeJsonNumber(raw) };
  }

  function parseValue() {
    skipWs();
    if (i >= n) fail('意外的输入结束');
    const ch = s[i];
    if (ch === '"') return parseString();
    if (ch === '{') return parseObject();
    if (ch === '[') return parseArray();
    if (ch === 't' && s.startsWith('true', i)) { i += 4; return { type: 'boolean', value: true, raw: 'true' }; }
    if (ch === 'f' && s.startsWith('false', i)) { i += 5; return { type: 'boolean', value: false, raw: 'false' }; }
    if (ch === 'n' && s.startsWith('null', i)) { i += 4; return { type: 'null', value: null, raw: 'null' }; }
    if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumber();
    fail('意外字符 ' + JSON.stringify(ch));
  }

  function parseArray() {
    i++; // '['
    skipWs();
    const items = [];
    if (s[i] === ']') { i++; return { type: 'array', items }; }
    while (true) {
      items.push(parseValue());
      skipWs();
      if (s[i] === ',') { i++; continue; }
      if (s[i] === ']') { i++; return { type: 'array', items }; }
      fail('数组缺少逗号或右括号');
    }
  }

  function parseObject() {
    i++; // '{'
    skipWs();
    const entries = [];
    if (s[i] === '}') { i++; return { type: 'object', entries }; }
    while (true) {
      skipWs();
      if (s[i] !== '"') fail('对象键必须是双引号字符串');
      const keyNode = parseString();
      skipWs();
      if (s[i] !== ':') fail('对象键后缺少冒号');
      i++;
      const valNode = parseValue();
      entries.push([keyNode.value, valNode]);
      skipWs();
      if (s[i] === ',') { i++; continue; }
      if (s[i] === '}') { i++; return { type: 'object', entries }; }
      fail('对象缺少逗号或右花括号');
    }
  }

  const ast = parseValue();
  skipWs();
  if (i !== n) fail('JSON 结束后存在多余内容');
  return ast;
}

/**
 * 将任意精度 JSON 数值字面量归一化，使得 1 == 1.0 == 1e0，且 9007199254740993 != 9007199254740992。
 */
export function normalizeJsonNumber(raw) {
  const m = raw.match(/^(-)?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/);
  if (!m) return raw;
  const neg = Boolean(m[1]);
  let digits = (m[2] + (m[3] || '')).replace(/^0+/, '');
  if (!digits) return '0';
  const fracLen = m[3] ? m[3].length : 0;
  const exp = (m[4] ? parseInt(m[4], 10) : 0) - fracLen;
  // 去掉末尾无意义的 0 并调整指数
  const trimmed = digits.replace(/0+$/, '');
  const zeroTail = digits.length - trimmed.length;
  const finalExp = exp + zeroTail;
  return (neg ? '-' : '') + trimmed + (finalExp === 0 ? '' : 'e' + finalExp);
}

function sortedEntries(entries) {
  // 若对象存在重复键，保留最后一次出现（与 JSON.parse 语义一致）
  const map = new Map();
  for (const [k, v] of entries) map.set(k, v);
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

export function formatCanonicalJson(ast, pretty = true, depth = 0) {
  switch (ast.type) {
    case 'null': return 'null';
    case 'boolean': return ast.value ? 'true' : 'false';
    case 'number': return ast.raw;
    case 'string': return JSON.stringify(ast.value);
    case 'array': {
      if (!ast.items.length) return '[]';
      if (!pretty) return '[' + ast.items.map(it => formatCanonicalJson(it, false)).join(',') + ']';
      const indent = '  '.repeat(depth + 1);
      const closeIndent = '  '.repeat(depth);
      return '[\n' + ast.items.map(it => indent + formatCanonicalJson(it, true, depth + 1)).join(',\n') + '\n' + closeIndent + ']';
    }
    case 'object': {
      const entries = sortedEntries(ast.entries);
      if (!entries.length) return '{}';
      if (!pretty) {
        return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + formatCanonicalJson(v, false)).join(',') + '}';
      }
      const indent = '  '.repeat(depth + 1);
      const closeIndent = '  '.repeat(depth);
      return '{\n' + entries.map(([k, v]) =>
        indent + JSON.stringify(k) + ': ' + formatCanonicalJson(v, true, depth + 1)
      ).join(',\n') + '\n' + closeIndent + '}';
    }
    default: return '';
  }
}

export function jsonAstEqual(a, b) {
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'null': return true;
    case 'boolean':
    case 'string':
      return a.value === b.value;
    case 'number':
      return a.canonical === b.canonical;
    case 'array':
      if (a.items.length !== b.items.length) return false;
      for (let i = 0; i < a.items.length; i++) {
        if (!jsonAstEqual(a.items[i], b.items[i])) return false;
      }
      return true;
    case 'object': {
      const ea = sortedEntries(a.entries);
      const eb = sortedEntries(b.entries);
      if (ea.length !== eb.length) return false;
      for (let i = 0; i < ea.length; i++) {
        if (ea[i][0] !== eb[i][0] || !jsonAstEqual(ea[i][1], eb[i][1])) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

function summarizeAst(ast) {
  const text = formatCanonicalJson(ast, false);
  return text.length > 120 ? text.slice(0, 120) + '…' : text;
}

function formatJsonPath(base, key) {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? base + '.' + key : base + '[' + JSON.stringify(key) + ']';
}

export function diffJsonAst(a, b, path = '$', state = { items: [], total: 0 }) {
  if (jsonAstEqual(a, b)) return state;

  const push = item => {
    state.total++;
    if (state.items.length < MAX_JSON_PATH_DIFFS) state.items.push(item);
  };

  if (a.type !== b.type) {
    push({ path, kind: 'changed', left: summarizeAst(a), right: summarizeAst(b) });
    return state;
  }

  if (a.type === 'object') {
    const mapA = new Map(sortedEntries(a.entries));
    const mapB = new Map(sortedEntries(b.entries));
    const allKeys = [...new Set([...mapA.keys(), ...mapB.keys()])].sort();
    for (const key of allKeys) {
      const childPath = formatJsonPath(path, key);
      if (!mapA.has(key)) {
        push({ path: childPath, kind: 'added', left: '', right: summarizeAst(mapB.get(key)) });
      } else if (!mapB.has(key)) {
        push({ path: childPath, kind: 'removed', left: summarizeAst(mapA.get(key)), right: '' });
      } else {
        diffJsonAst(mapA.get(key), mapB.get(key), childPath, state);
      }
    }
    return state;
  }

  if (a.type === 'array') {
    const maxLen = Math.max(a.items.length, b.items.length);
    for (let i = 0; i < maxLen; i++) {
      const childPath = path + '[' + i + ']';
      if (i >= a.items.length) {
        push({ path: childPath, kind: 'added', left: '', right: summarizeAst(b.items[i]) });
      } else if (i >= b.items.length) {
        push({ path: childPath, kind: 'removed', left: summarizeAst(a.items[i]), right: '' });
      } else {
        diffJsonAst(a.items[i], b.items[i], childPath, state);
      }
    }
    return state;
  }

  push({ path, kind: 'changed', left: summarizeAst(a), right: summarizeAst(b) });
  return state;
}

function getAstTopField(ast, fieldName) {
  if (!ast || ast.type !== 'object') return { found: false, value: '' };
  let val = null;
  let found = false;
  for (const [k, v] of ast.entries) {
    if (k === fieldName) {
      val = v;
      found = true;
    }
  }
  if (!found) return { found: false, value: '' };
  return {
    found: true,
    value: val.type === 'string' ? val.value : formatCanonicalJson(val, false)
  };
}

function normalizeLineKey(line, options) {
  let out = line;
  if (options.ignoreWhitespace) out = out.trim();
  if (options.ignoreCase) out = out.toLowerCase();
  return out;
}

/**
 * 整数序列的 Myers O((N+M)D) 差异算法（有界 maxD），超界时自动回退到滑动窗口对齐以保证大文件线性内存。
 * 返回操作数组：{ op: '=' | '-' | '+', aStart, aLen, bStart, bLen }
 */
function diffIntArrays(a, b, maxD = MYERS_MAX_D) {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return [{ op: '+', aStart: 0, aLen: 0, bStart: 0, bLen: m }];
  if (m === 0) return [{ op: '-', aStart: 0, aLen: n, bStart: 0, bLen: 0 }];

  const limit = Math.min(maxD, n + m);
  const offset = limit;
  const v = new Int32Array(2 * limit + 1);
  const trace = [];

  let foundD = -1;
  outer:
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break outer;
      }
    }
  }

  if (foundD === -1) {
    return greedySyncDiff(a, b);
  }

  // 回溯路径
  const edits = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d];
    const k = x - y;
    const prevK = (k === -d || (k !== d && prevV[d + k - 1] < prevV[d + k + 1])) ? k + 1 : k - 1;
    const prevX = prevV[d + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      edits.push('=');
      x--;
      y--;
    }
    if (x === prevX) {
      edits.push('+');
      y--;
    } else {
      edits.push('-');
      x--;
    }
  }
  while (x > 0 && y > 0) {
    edits.push('=');
    x--;
    y--;
  }
  while (x > 0) { edits.push('-'); x--; }
  while (y > 0) { edits.push('+'); y--; }

  edits.reverse();
  return compressEdits(edits);
}

function greedySyncDiff(a, b) {
  const ops = [];
  let i = 0;
  let j = 0;
  const n = a.length;
  const m = b.length;
  const lookahead = 64;

  const pushOp = (op, aStart, aLen, bStart, bLen) => {
    const prev = ops[ops.length - 1];
    if (prev && prev.op === op) {
      prev.aLen += aLen;
      prev.bLen += bLen;
    } else {
      ops.push({ op, aStart, aLen, bStart, bLen });
    }
  };

  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pushOp('=', i, 1, j, 1);
      i++;
      j++;
      continue;
    }
    // 在窗口内寻找最近重同步点
    let bestShiftA = -1;
    let bestShiftB = -1;
    let bestCost = Infinity;
    const maxA = Math.min(lookahead, n - i);
    const maxB = Math.min(lookahead, m - j);

    for (let da = 0; da < maxA; da++) {
      for (let db = 0; db < maxB; db++) {
        if (da + db >= bestCost) break;
        if (a[i + da] === b[j + db]) {
          bestCost = da + db;
          bestShiftA = da;
          bestShiftB = db;
        }
      }
    }

    if (bestShiftA >= 0) {
      if (bestShiftA > 0) pushOp('-', i, bestShiftA, j, 0);
      if (bestShiftB > 0) pushOp('+', i + bestShiftA, 0, j, bestShiftB);
      i += bestShiftA;
      j += bestShiftB;
    } else {
      pushOp('-', i, 1, j, 0);
      pushOp('+', i + 1, 0, j, 1);
      i++;
      j++;
    }
  }
  if (i < n) pushOp('-', i, n - i, j, 0);
  if (j < m) pushOp('+', i, 0, j, m - j);
  return ops;
}

function compressEdits(edits) {
  const ops = [];
  let aIdx = 0;
  let bIdx = 0;
  for (const op of edits) {
    const aLen = op === '+' ? 0 : 1;
    const bLen = op === '-' ? 0 : 1;
    const prev = ops[ops.length - 1];
    if (prev && prev.op === op) {
      prev.aLen += aLen;
      prev.bLen += bLen;
    } else {
      ops.push({ op, aStart: aIdx, aLen, bStart: bIdx, bLen });
    }
    aIdx += aLen;
    bIdx += bLen;
  }
  return ops;
}

/**
 * 对比两组行数组，输出对齐后的行级差异表、差异块索引与统计信息。
 */
export function diffLineArrays(leftLines, rightLines, options = {}) {
  const { ignoreCase = false, ignoreWhitespace = false } = options;
  const n = leftLines.length;
  const m = rightLines.length;

  // 将行映射为 32 位整数 ID
  const dict = new Map();
  let nextId = 1;
  const toIds = lines => {
    const arr = new Int32Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      const key = (ignoreCase || ignoreWhitespace) ? normalizeLineKey(lines[i], options) : lines[i];
      let id = dict.get(key);
      if (!id) {
        id = nextId++;
        dict.set(key, id);
      }
      arr[i] = id;
    }
    return arr;
  };

  const aIds = toIds(leftLines);
  const bIds = toIds(rightLines);

  // 裁剪公共前缀和公共后缀，大幅加速大文件局部改动对比
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    aIds[n - 1 - suffix] === bIds[m - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = aIds.subarray(prefix, n - suffix);
  const midB = bIds.subarray(prefix, m - suffix);
  const midOps = diffIntArrays(midA, midB);

  const ops = [];
  if (prefix > 0) ops.push({ op: '=', aStart: 0, aLen: prefix, bStart: 0, bLen: prefix });
  for (const op of midOps) {
    ops.push({
      op: op.op,
      aStart: op.aStart + prefix,
      aLen: op.aLen,
      bStart: op.bStart + prefix,
      bLen: op.bLen
    });
  }
  if (suffix > 0) {
    ops.push({ op: '=', aStart: n - suffix, aLen: suffix, bStart: m - suffix, bLen: suffix });
  }

  // 将相邻的 '-' 和 '+' 配对为 'modify' 行，并记录差异块起止索引
  const rows = [];
  const hunks = [];
  let equalLines = 0;
  let addedLines = 0;
  let removedLines = 0;
  let modifiedLines = 0;

  let k = 0;
  while (k < ops.length) {
    const cur = ops[k];
    if (cur.op === '=') {
      for (let t = 0; t < cur.aLen; t++) {
        const lLine = leftLines[cur.aStart + t];
        const rLine = rightLines[cur.bStart + t];
        rows.push({
          type: 'equal',
          leftLine: cur.aStart + t + 1,
          rightLine: cur.bStart + t + 1,
          left: lLine,
          right: rLine
        });
        equalLines++;
      }
      k++;
      continue;
    }

    // 收集连续的变更段
    const delLines = [];
    const addLines = [];
    while (k < ops.length && ops[k].op !== '=') {
      const seg = ops[k];
      if (seg.op === '-') {
        for (let t = 0; t < seg.aLen; t++) {
          delLines.push({ line: seg.aStart + t + 1, text: leftLines[seg.aStart + t] });
        }
      } else {
        for (let t = 0; t < seg.bLen; t++) {
          addLines.push({ line: seg.bStart + t + 1, text: rightLines[seg.bStart + t] });
        }
      }
      k++;
    }

    const hunkStart = rows.length;
    const paired = Math.min(delLines.length, addLines.length);
    for (let t = 0; t < paired; t++) {
      rows.push({
        type: 'modify',
        leftLine: delLines[t].line,
        rightLine: addLines[t].line,
        left: delLines[t].text,
        right: addLines[t].text
      });
      modifiedLines++;
    }
    for (let t = paired; t < delLines.length; t++) {
      rows.push({
        type: 'delete',
        leftLine: delLines[t].line,
        rightLine: null,
        left: delLines[t].text,
        right: ''
      });
      removedLines++;
    }
    for (let t = paired; t < addLines.length; t++) {
      rows.push({
        type: 'insert',
        leftLine: null,
        rightLine: addLines[t].line,
        left: '',
        right: addLines[t].text
      });
      addedLines++;
    }
    hunks.push({ start: hunkStart, end: rows.length - 1 });
  }

  return {
    rows,
    hunks,
    stats: {
      totalRows: rows.length,
      leftLines: n,
      rightLines: m,
      equalLines,
      addedLines,
      removedLines,
      modifiedLines,
      hunkCount: hunks.length
    }
  };
}

/**
 * 词级/字符级行内差异（仅在渲染可见页时按需调用，保证大文件流畅）。
 * 返回 { left: Array<{ text, changed }>, right: Array<{ text, changed }> }
 */
export function diffInlineTokens(leftStr, rightStr) {
  if (leftStr === rightStr) {
    return {
      left: [{ text: leftStr, changed: false }],
      right: [{ text: rightStr, changed: false }]
    };
  }
  if (!leftStr) {
    return { left: [], right: [{ text: rightStr, changed: true }] };
  }
  if (!rightStr) {
    return { left: [{ text: leftStr, changed: true }], right: [] };
  }
  // 超长单行回退到前后公共子串裁剪，避免 O(L*D) 开销
  if (leftStr.length > INLINE_MAX_LEN || rightStr.length > INLINE_MAX_LEN) {
    return diffPrefixSuffixOnly(leftStr, rightStr);
  }

  const tokenize = str => str.match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/g) || [];
  const tokA = tokenize(leftStr);
  const tokB = tokenize(rightStr);
  if (tokA.length + tokB.length > 1600) {
    return diffPrefixSuffixOnly(leftStr, rightStr);
  }

  const dict = new Map();
  let nextId = 1;
  const encode = arr => {
    const out = new Int32Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      let id = dict.get(arr[i]);
      if (!id) { id = nextId++; dict.set(arr[i], id); }
      out[i] = id;
    }
    return out;
  };
  const ops = diffIntArrays(encode(tokA), encode(tokB), 300);

  const leftOut = [];
  const rightOut = [];
  const append = (arr, text, changed) => {
    if (!text) return;
    const last = arr[arr.length - 1];
    if (last && last.changed === changed) last.text += text;
    else arr.push({ text, changed });
  };

  for (const op of ops) {
    if (op.op === '=') {
      const seg = tokA.slice(op.aStart, op.aStart + op.aLen).join('');
      append(leftOut, seg, false);
      append(rightOut, seg, false);
    } else if (op.op === '-') {
      append(leftOut, tokA.slice(op.aStart, op.aStart + op.aLen).join(''), true);
    } else {
      append(rightOut, tokB.slice(op.bStart, op.bStart + op.bLen).join(''), true);
    }
  }
  return { left: leftOut, right: rightOut };
}

function diffPrefixSuffixOnly(a, b) {
  let p = 0;
  const minLen = Math.min(a.length, b.length);
  while (p < minLen && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < minLen - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  const left = [];
  const right = [];
  if (p) { left.push({ text: a.slice(0, p), changed: false }); right.push({ text: b.slice(0, p), changed: false }); }
  if (a.length - p - s > 0) left.push({ text: a.slice(p, a.length - s), changed: true });
  if (b.length - p - s > 0) right.push({ text: b.slice(p, b.length - s), changed: true });
  if (s) { left.push({ text: a.slice(a.length - s), changed: false }); right.push({ text: b.slice(b.length - s), changed: false }); }
  return { left, right };
}

function splitLinesPreserve(text, ignoreLineEndings = true) {
  if (!text) return [];
  if (ignoreLineEndings) {
    return text.replace(/\r\n?/g, '\n').split('\n');
  }
  return text.split('\n');
}

/**
 * 统一多格式内容对比入口。
 * format: 'text' | 'json' | 'jsonl' | 'markdown'
 * options: { mode, keyField, ignoreCase, ignoreWhitespace, ignoreLineEndings }
 */
export function compareContents(leftRaw, rightRaw, format = 'text', options = {}) {
  const leftText = String(leftRaw ?? '');
  const rightText = String(rightRaw ?? '');
  const {
    mode = format === 'json' || format === 'jsonl' ? 'semantic' : 'raw',
    keyField = '',
    ignoreCase = false,
    ignoreWhitespace = false,
    ignoreLineEndings = true
  } = options;

  const exactIdentical = leftText === rightText;
  const lfLeft = leftText.replace(/\r\n?/g, '\n');
  const lfRight = rightText.replace(/\r\n?/g, '\n');
  const lineEndingOnly = !exactIdentical && lfLeft === lfRight;

  // JSON 语义对比
  if (format === 'json' && mode === 'semantic') {
    let astA, astB;
    try {
      astA = parseJsonLossless(leftText);
    } catch (error) {
      return { error: '基准内容 A 不是有效 JSON：' + error.message };
    }
    try {
      astB = parseJsonLossless(rightText);
    } catch (error) {
      return { error: '对比内容 B 不是有效 JSON：' + error.message };
    }

    const semanticEqual = jsonAstEqual(astA, astB);
    const canonA = formatCanonicalJson(astA, true);
    const canonB = formatCanonicalJson(astB, true);
    const pathDiffs = semanticEqual ? { items: [], total: 0 } : diffJsonAst(astA, astB);
    const lineResult = diffLineArrays(canonA.split('\n'), canonB.split('\n'), {});

    return {
      format,
      mode,
      exactIdentical,
      consistent: semanticEqual,
      lineEndingOnly,
      formatOnly: semanticEqual && !exactIdentical,
      ...lineResult,
      jsonPathDiffs: pathDiffs.items,
      jsonPathDiffTotal: pathDiffs.total
    };
  }

  // JSONL 对比（按行语义 / 按字段匹配 / 原文）
  if (format === 'jsonl' && mode !== 'raw') {
    const rawLinesA = lfLeft === '' ? [] : lfLeft.replace(/\n$/, '').split('\n');
    const rawLinesB = lfRight === '' ? [] : lfRight.replace(/\n$/, '').split('\n');

    const parseJsonlLine = (line, index) => {
      if (!line.trim()) return { ok: false, error: '空行', canonical: '[第 ' + (index + 1) + ' 行 · 空行]', raw: line, line: index + 1 };
      try {
        const ast = parseJsonLossless(line);
        return { ok: true, ast, canonical: formatCanonicalJson(ast, false), raw: line, line: index + 1 };
      } catch (error) {
        return { ok: false, error: error.message, canonical: '[第 ' + (index + 1) + ' 行 · 无效 JSON] ' + line, raw: line, line: index + 1 };
      }
    };

    const parsedA = rawLinesA.map(parseJsonlLine);
    const parsedB = rawLinesB.map(parseJsonlLine);
    const invalidA = parsedA.filter(x => !x.ok).length;
    const invalidB = parsedB.filter(x => !x.ok).length;

    if (mode === 'key' && keyField.trim()) {
      const field = keyField.trim();
      const indexRecords = parsed => {
        const map = new Map();
        const order = [];
        const dupCounts = new Map();
        for (const rec of parsed) {
          let baseKey;
          if (!rec.ok) {
            baseKey = '__invalid_line_' + rec.line;
          } else {
            const f = getAstTopField(rec.ast, field);
            baseKey = f.found ? 'k:' + f.value : '__missing_key_line_' + rec.line;
          }
          const seen = (dupCounts.get(baseKey) || 0) + 1;
          dupCounts.set(baseKey, seen);
          const uniqueKey = seen === 1 ? baseKey : baseKey + '#' + seen;
          map.set(uniqueKey, rec);
          order.push(uniqueKey);
        }
        return { map, order };
      };

      const idxA = indexRecords(parsedA);
      const idxB = indexRecords(parsedB);
      const allKeys = [...idxA.order];
      for (const k of idxB.order) if (!idxA.map.has(k)) allKeys.push(k);

      const rows = [];
      const hunks = [];
      const pathDiffs = [];
      let pathDiffTotal = 0;
      let equalLines = 0;
      let addedLines = 0;
      let removedLines = 0;
      let modifiedLines = 0;

      for (const k of allKeys) {
        const recA = idxA.map.get(k);
        const recB = idxB.map.get(k);
        const displayKey = k.startsWith('k:') ? k.slice(2) : k;
        if (recA && recB) {
          const same = recA.ok && recB.ok
            ? jsonAstEqual(recA.ast, recB.ast)
            : recA.raw === recB.raw;
          if (same) {
            rows.push({
              type: 'equal',
              leftLine: recA.line,
              rightLine: recB.line,
              left: recA.canonical,
              right: recB.canonical,
              recordKey: displayKey
            });
            equalLines++;
          } else {
            hunks.push({ start: rows.length, end: rows.length });
            rows.push({
              type: 'modify',
              leftLine: recA.line,
              rightLine: recB.line,
              left: recA.canonical,
              right: recB.canonical,
              recordKey: displayKey
            });
            modifiedLines++;
            if (recA.ok && recB.ok) {
              const sub = diffJsonAst(recA.ast, recB.ast, field + '=' + displayKey);
              pathDiffTotal += sub.total;
              for (const item of sub.items) {
                if (pathDiffs.length < MAX_JSON_PATH_DIFFS) pathDiffs.push(item);
              }
            }
          }
        } else if (recA) {
          hunks.push({ start: rows.length, end: rows.length });
          rows.push({
            type: 'delete',
            leftLine: recA.line,
            rightLine: null,
            left: recA.canonical,
            right: '',
            recordKey: displayKey
          });
          removedLines++;
          pathDiffTotal++;
          if (pathDiffs.length < MAX_JSON_PATH_DIFFS) {
            pathDiffs.push({ path: field + '=' + displayKey, kind: 'removed', left: recA.canonical.slice(0, 120), right: '' });
          }
        } else {
          hunks.push({ start: rows.length, end: rows.length });
          rows.push({
            type: 'insert',
            leftLine: null,
            rightLine: recB.line,
            left: '',
            right: recB.canonical,
            recordKey: displayKey
          });
          addedLines++;
          pathDiffTotal++;
          if (pathDiffs.length < MAX_JSON_PATH_DIFFS) {
            pathDiffs.push({ path: field + '=' + displayKey, kind: 'added', left: '', right: recB.canonical.slice(0, 120) });
          }
        }
      }

      const consistent = addedLines === 0 && removedLines === 0 && modifiedLines === 0;
      return {
        format,
        mode,
        keyField: field,
        exactIdentical,
        consistent,
        lineEndingOnly,
        formatOnly: consistent && !exactIdentical,
        invalidLines: { left: invalidA, right: invalidB },
        rows,
        hunks,
        stats: {
          totalRows: rows.length,
          leftLines: parsedA.length,
          rightLines: parsedB.length,
          equalLines,
          addedLines,
          removedLines,
          modifiedLines,
          hunkCount: hunks.length
        },
        jsonPathDiffs: pathDiffs,
        jsonPathDiffTotal: pathDiffTotal
      };
    }

    // 默认 JSONL 按行语义对比
    const canonA = parsedA.map(r => r.canonical);
    const canonB = parsedB.map(r => r.canonical);
    const lineResult = diffLineArrays(canonA, canonB, {});
    const consistent = lineResult.stats.addedLines === 0 &&
      lineResult.stats.removedLines === 0 &&
      lineResult.stats.modifiedLines === 0;

    return {
      format,
      mode: 'semantic',
      exactIdentical,
      consistent,
      lineEndingOnly,
      formatOnly: consistent && !exactIdentical,
      invalidLines: { left: invalidA, right: invalidB },
      ...lineResult,
      jsonPathDiffs: [],
      jsonPathDiffTotal: 0
    };
  }

  // 文本 / Markdown / JSON(L) 原文逐行对比
  const linesA = splitLinesPreserve(leftText, ignoreLineEndings);
  const linesB = splitLinesPreserve(rightText, ignoreLineEndings);
  const lineResult = diffLineArrays(linesA, linesB, { ignoreCase, ignoreWhitespace });
  const consistent = lineResult.stats.addedLines === 0 &&
    lineResult.stats.removedLines === 0 &&
    lineResult.stats.modifiedLines === 0;

  return {
    format,
    mode,
    exactIdentical,
    consistent,
    lineEndingOnly: consistent && lineEndingOnly,
    formatOnly: consistent && !exactIdentical && !lineEndingOnly,
    ...lineResult,
    jsonPathDiffs: [],
    jsonPathDiffTotal: 0
  };
}
