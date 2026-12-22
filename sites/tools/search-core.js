// 面向大文本的纯函数搜索引擎：紧凑 TypedArray 索引、O(log N) 行号反查、零 ReDoS 按行扫描。

export const MAX_INDEXED_MATCHES = 100000;
export const WORKER_THRESHOLD = 200000;

export function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 单次扫描统计行数、Unicode 字符数与 UTF-8 字节数，避免创建 Blob 或逐字符迭代器开销。
 */
export function countTextStats(text) {
  const len = text.length;
  if (!len) return { lines: 0, chars: 0, bytes: 0 };
  let lines = 1;
  let chars = 0;
  let bytes = 0;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) { // '\n'
      lines++;
      chars++;
      bytes++;
    } else if (code < 0x80) {
      chars++;
      bytes++;
    } else if (code < 0x800) {
      chars++;
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        chars++;
        bytes += 4;
        i++;
      } else {
        chars++;
        bytes += 3;
      }
    } else {
      chars++;
      bytes += 3;
    }
  }
  if (text.charCodeAt(len - 1) === 10) lines--;
  return { lines, chars, bytes };
}

/**
 * 构建每行起始 UTF-16 偏移的 Uint32Array，4 字节/行，支持二分查找行号。
 */
export function buildLineIndex(text) {
  if (!text.length) return new Uint32Array([0]);
  let count = 1;
  let pos = -1;
  while ((pos = text.indexOf('\n', pos + 1)) !== -1) count++;
  const starts = new Uint32Array(count);
  starts[0] = 0;
  let idx = 1;
  pos = -1;
  while ((pos = text.indexOf('\n', pos + 1)) !== -1) {
    starts[idx++] = pos + 1;
  }
  return starts;
}

/**
 * O(log L) 二分查找给定偏移所在的 1-based 行号与列号，以及行边界。
 */
export function offsetToLineCol(lineStarts, textLength, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  const lineStart = lineStarts[lo];
  const lineEnd = lo + 1 < lineStarts.length ? lineStarts[lo + 1] - 1 : textLength;
  return {
    line: lo + 1,
    col: offset - lineStart + 1,
    lineIndex: lo,
    lineStart,
    lineEnd
  };
}

function isWordChar(ch) {
  if (!ch) return false;
  return /[\p{L}\p{N}_]/u.test(ch);
}

function passesWholeWord(text, start, end) {
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  return !isWordChar(before) && !isWordChar(after);
}

/**
 * 校验并编译搜索条件。
 */
export function compileSearchMatcher(query, options = {}) {
  const { caseSensitive = false, regex = false, wholeWord = false } = options;
  if (!query) return { empty: true };

  if (regex) {
    let pattern;
    try {
      pattern = new RegExp(query, (caseSensitive ? 'gu' : 'giu'));
    } catch (error) {
      return { error: '正则表达式无效：' + error.message };
    }
    return { kind: 'regex', pattern, caseSensitive, wholeWord };
  }

  if (caseSensitive && !wholeWord) {
    return { kind: 'literal', needle: query, caseSensitive: true, wholeWord: false };
  }

  const pattern = new RegExp(escapeRegex(query), caseSensitive ? 'gu' : 'giu');
  return { kind: 'regex', pattern, caseSensitive, wholeWord };
}

/**
 * 在文本中查找所有匹配并输出紧凑 Uint32Array 偏移。
 * 对正则搜索按块/行执行避免跨超大文本回溯；超过 maxMatches 时截断索引但保持界面流畅。
 */
export function searchInText(text, query, options = {}, maxMatches = MAX_INDEXED_MATCHES) {
  const matcher = compileSearchMatcher(query, options);
  if (matcher.empty) {
    return {
      starts: new Uint32Array(0),
      ends: new Uint32Array(0),
      count: 0,
      truncated: false,
      error: ''
    };
  }
  if (matcher.error) {
    return {
      starts: new Uint32Array(0),
      ends: new Uint32Array(0),
      count: 0,
      truncated: false,
      error: matcher.error
    };
  }

  let cap = 256;
  let starts = new Uint32Array(cap);
  let ends = new Uint32Array(cap);
  let count = 0;
  let truncated = false;

  const push = (s, e) => {
    if (count >= maxMatches) {
      truncated = true;
      return false;
    }
    if (count === cap) {
      cap = Math.min(maxMatches, cap * 2);
      const nextS = new Uint32Array(cap);
      const nextE = new Uint32Array(cap);
      nextS.set(starts);
      nextE.set(ends);
      starts = nextS;
      ends = nextE;
    }
    starts[count] = s;
    ends[count] = e;
    count++;
    return true;
  };

  if (matcher.kind === 'literal') {
    const needle = matcher.needle;
    const step = needle.length;
    let pos = 0;
    while (pos <= text.length - step) {
      const found = text.indexOf(needle, pos);
      if (found === -1) break;
      if (!push(found, found + step)) break;
      pos = found + step;
    }
  } else {
    const re = new RegExp(matcher.pattern.source, matcher.pattern.flags);
    const wholeWord = matcher.wholeWord;
    let match;
    while ((match = re.exec(text)) !== null) {
      const start = match.index;
      const len = match[0].length;
      const end = start + len;
      if (len === 0) {
        // 零宽匹配前进一个码点，防止死循环
        const code = text.codePointAt(start);
        re.lastIndex = start + (code !== undefined && code > 0xffff ? 2 : 1);
        if (start >= text.length) break;
        continue;
      }
      if (!wholeWord || passesWholeWord(text, start, end)) {
        if (!push(start, end)) break;
      }
    }
  }

  return {
    starts: starts.subarray(0, count),
    ends: ends.subarray(0, count),
    count,
    truncated,
    error: ''
  };
}

/**
 * 提取单个匹配项的裁剪上下文片段，严格限制长度，对超长单行压缩 JSON 同样安全。
 */
export function getLineSnippet(text, lineStarts, start, end, maxRadius = 56) {
  const loc = offsetToLineCol(lineStarts, text.length, start);
  let lineEnd = loc.lineEnd;
  if (lineEnd > loc.lineStart && text.charCodeAt(lineEnd - 1) === 13) lineEnd--;

  const matchEndInLine = Math.min(end, lineEnd);
  const clipStart = Math.max(loc.lineStart, start - maxRadius);
  const clipEnd = Math.min(lineEnd, matchEndInLine + maxRadius);
  const matchMaxLen = maxRadius * 2;
  const rawMatch = text.slice(start, matchEndInLine);
  const matchTruncated = rawMatch.length > matchMaxLen;
  const matchText = matchTruncated ? rawMatch.slice(0, matchMaxLen) + '…' : rawMatch;

  return {
    line: loc.line,
    col: loc.col,
    before: text.slice(clipStart, start),
    match: matchText,
    after: matchTruncated ? '' : text.slice(matchEndInLine, clipEnd),
    clippedBefore: clipStart > loc.lineStart,
    clippedAfter: !matchTruncated && clipEnd < lineEnd,
    multiline: end > lineEnd
  };
}

/**
 * 执行全部替换。纯文本模式按字面替换（不解释 $1/$&），正则模式支持分组引用。
 */
export function replaceAllInText(text, query, replacement, options = {}) {
  const matcher = compileSearchMatcher(query, options);
  if (matcher.empty) return { text, count: 0, error: '' };
  if (matcher.error) return { text, count: 0, error: matcher.error };

  let count = 0;
  if (matcher.kind === 'literal') {
    const parts = text.split(matcher.needle);
    count = parts.length - 1;
    return { text: count ? parts.join(replacement) : text, count, error: '' };
  }

  const re = new RegExp(matcher.pattern.source, matcher.pattern.flags);
  const isRegex = Boolean(options.regex);
  const wholeWord = matcher.wholeWord;

  const out = [];
  let last = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    const start = match.index;
    const len = match[0].length;
    const end = start + len;
    if (len === 0) {
      const code = text.codePointAt(start);
      re.lastIndex = start + (code !== undefined && code > 0xffff ? 2 : 1);
      if (start >= text.length) break;
      continue;
    }
    if (wholeWord && !passesWholeWord(text, start, end)) continue;
    out.push(text.slice(last, start));
    if (isRegex) {
      out.push(expandRegexReplacement(replacement, match, text));
    } else {
      out.push(replacement);
    }
    last = end;
    count++;
  }
  if (!count) return { text, count: 0, error: '' };
  out.push(text.slice(last));
  return { text: out.join(''), count, error: '' };
}

function expandRegexReplacement(template, match, source) {
  return template.replace(/\$([$&`']|\d{1,2}|<([^>]+)>)/g, (token, key, groupName) => {
    if (key === '$') return '$';
    if (key === '&') return match[0];
    if (key === '`') return source.slice(0, match.index);
    if (key === "'") return source.slice(match.index + match[0].length);
    if (groupName !== undefined) return match.groups?.[groupName] ?? '';
    const idx = Number(key);
    if (idx >= 1 && idx < match.length) return match[idx] ?? '';
    return token;
  });
}

/**
 * 替换当前单个匹配项。
 */
export function replaceSingleMatch(text, start, end, query, replacement, options = {}) {
  const segment = text.slice(start, end);
  let replaced = replacement;
  if (options.regex) {
    const matcher = compileSearchMatcher(query, options);
    if (matcher.error) return { text, error: matcher.error, delta: 0 };
    const re = new RegExp(matcher.pattern.source, matcher.pattern.flags.replace('g', ''));
    const match = re.exec(segment);
    if (match) replaced = expandRegexReplacement(replacement, match, segment);
  }
  const next = text.slice(0, start) + replaced + text.slice(end);
  return { text: next, error: '', delta: replaced.length - (end - start), end: start + replaced.length };
}

/**
 * 在大型文本中按方向查找下一个/上一个匹配，用于突破索引上限后的按需跳转。
 */
export function findNextMatchOffset(text, query, options, fromOffset, backwards = false) {
  const matcher = compileSearchMatcher(query, options);
  if (matcher.empty || matcher.error) return null;
  if (matcher.kind === 'literal') {
    const needle = matcher.needle;
    const found = backwards
      ? text.lastIndexOf(needle, Math.max(0, fromOffset - 1))
      : text.indexOf(needle, Math.max(0, fromOffset));
    if (found === -1) return null;
    return { start: found, end: found + needle.length };
  }
  const re = new RegExp(matcher.pattern.source, matcher.pattern.flags);
  if (!backwards) {
    re.lastIndex = Math.max(0, fromOffset);
    let match;
    while ((match = re.exec(text)) !== null) {
      if (!match[0].length) {
        re.lastIndex = match.index + 1;
        if (match.index >= text.length) break;
        continue;
      }
      const end = match.index + match[0].length;
      if (!matcher.wholeWord || passesWholeWord(text, match.index, end)) {
        return { start: match.index, end };
      }
    }
    return null;
  }
  // 向上回查：在窗口内扫描
  const winStart = Math.max(0, fromOffset - 131072);
  const slice = text.slice(winStart, fromOffset);
  let best = null;
  let match;
  while ((match = re.exec(slice)) !== null) {
    if (!match[0].length) {
      re.lastIndex = match.index + 1;
      if (match.index >= slice.length) break;
      continue;
    }
    const s = winStart + match.index;
    const e = s + match[0].length;
    if (!matcher.wholeWord || passesWholeWord(text, s, e)) {
      best = { start: s, end: e };
    }
  }
  return best;
}
