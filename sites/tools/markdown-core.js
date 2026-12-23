// 完整 Markdown 渲染核心：基于 markdown-it + KaTeX (+mhchem) + highlight.js + DOMPurify + 按需 Mermaid。
// 支持：CommonMark + GFM（表格、任务列表、删除线、自动链接、脚注、GitHub 提示块）、
// 安全内嵌 HTML 标签（<details>/<summary>、<table>、<div>/<span>、<kbd>/<mark>/<u>/<sub>/<sup>/<ruby>/<center>/<font>/<img> 等）、
// LaTeX 数学公式（$...$、$$...$$、\(...\)、\[...\]、```math/latex/katex）、
// Mermaid 流程图/时序图/类图/状态图/甘特图/思维导图等（按需加载 + SVG 缓存防闪烁）、
// YAML Frontmatter 元信息头、==高亮==、[TOC] 目录宏，以及源码行号映射（用于同步滚动与渲染态对比）。

import { DOMPurify, MarkdownIt, footnotePlugin, hljs } from './vendor/markdown-deps.js?v=4';
import katex from './vendor/katex.js?v=4';

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…'
};

const ALERT_TITLES = {
  note: '说明',
  tip: '提示',
  important: '重要',
  warning: '注意',
  caution: '警告'
};

const MATH_FENCE_LANGS = new Set(['math', 'latex', 'tex', 'katex']);

// Mermaid 已渲染 SVG 缓存，编辑文档其他部分时直接同步复用，消除图表闪烁。
const mermaidSvgCache = new Map();
const MAX_MERMAID_CACHE = 120;
let mermaidPromise = null;
let mermaidIdSeq = 0;

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeEntities(str) {
  return String(str).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try { return String.fromCodePoint(code); } catch { return full; }
      }
      return full;
    }
    const lower = body.toLowerCase();
    return Object.hasOwn(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : full;
  });
}

/**
 * 校验并清洗 URL，拦截 javascript:/vbscript:/data:text/html 等危险协议。
 */
export function sanitizeUrl(rawUrl, isImage = false) {
  const cleaned = decodeEntities(String(rawUrl || ''))
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .trim();
  if (!cleaned) return { ok: false, external: false, url: '' };

  if (isImage) {
    if (/^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/i.test(cleaned)) {
      return { ok: true, external: false, url: cleaned.replace(/\s+/g, '') };
    }
    if (/^blob:/i.test(cleaned)) {
      return { ok: true, external: false, url: cleaned };
    }
  }
  if (/^https?:\/\//i.test(cleaned)) {
    return { ok: true, external: true, url: cleaned };
  }
  if (!isImage && /^(mailto|tel):/i.test(cleaned)) {
    return { ok: true, external: true, url: cleaned };
  }
  if (cleaned.startsWith('#') || cleaned.startsWith('/') || cleaned.startsWith('./') || cleaned.startsWith('../')) {
    if (cleaned.startsWith('//')) return { ok: false, external: false, url: '' };
    return { ok: true, external: false, url: cleaned };
  }
  const colon = cleaned.indexOf(':');
  const slash = cleaned.search(/[/?#]/);
  if (colon === -1 || (slash !== -1 && slash < colon)) {
    return { ok: true, external: false, url: cleaned };
  }
  return { ok: false, external: false, url: '' };
}

function sanitizeInlineStyle(styleValue) {
  if (!styleValue) return '';
  const raw = String(styleValue);
  // 拦截 CSS url() 外链请求、expression()、@import、behavior 等潜在泄露与攻击向量
  if (/url\s*\(|expression\s*\(|@import|javascript:|vbscript:|-moz-binding|behavior\s*:/i.test(raw)) {
    return raw
      .split(';')
      .map(decl => decl.trim())
      .filter(decl => decl && !/url\s*\(|expression\s*\(|@import|javascript:|vbscript:|-moz-binding|behavior\s*:|position\s*:\s*fixed/i.test(decl))
      .join('; ');
  }
  if (/position\s*:\s*fixed/i.test(raw)) {
    return raw.replace(/position\s*:\s*fixed/gi, 'position: relative');
  }
  return raw;
}

function slugify(text, used) {
  const base = String(text || '')
    .toLowerCase()
    .replace(/[`*_~[\]()<>]/g, '')
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-') || 'section';
  let slug = 'md-h-' + base;
  let n = 2;
  while (used.has(slug)) slug = 'md-h-' + base + '-' + n++;
  used.add(slug);
  return slug;
}

function renderKatexSafe(tex, displayMode) {
  const trimmed = String(tex || '').trim();
  if (!trimmed) return '';
  try {
    return katex.renderToString(trimmed, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      output: 'htmlAndMathml'
    });
  } catch (error) {
    const cls = displayMode ? 'md-math-error md-math-block' : 'md-math-error';
    return '<code class="' + cls + '" title="' + escapeHtml(error.message || '公式语法错误') + '">' +
      escapeHtml(trimmed) + '</code>';
  }
}

export function highlightCode(code, lang) {
  const raw = String(code || '');
  const cleanLang = String(lang || '').trim().toLowerCase().split(/\s+/)[0];
  if (raw.length > 60000) return escapeHtml(raw);
  if (cleanLang && hljs.getLanguage(cleanLang)) {
    try {
      return hljs.highlight(raw, { language: cleanLang, ignoreIllegals: true }).value;
    } catch {
      return escapeHtml(raw);
    }
  }
  return escapeHtml(raw);
}

/**
 * 提取顶部 YAML Frontmatter（若存在），并保持正文精确行号偏移。
 */
function extractFrontmatter(lines) {
  if (lines.length < 3 || lines[0].trim() !== '---') return null;
  let endIdx = -1;
  const maxScan = Math.min(lines.length, 80);
  for (let i = 1; i < maxScan; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '---' || trimmed === '...') {
      endIdx = i;
      break;
    }
  }
  if (endIdx <= 1) return null;
  const bodyLines = lines.slice(1, endIdx);
  const entries = [];
  for (const line of bodyLines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^([A-Za-z0-9_\u4e00-\u9fa5.-]+)\s*:\s*(.*)$/);
    if (m) {
      entries.push([m[1].trim(), m[2].trim().replace(/^["']|["']$/g, '')]);
    } else if (entries.length && /^\s+-\s+(.+)$/.test(line)) {
      const item = line.replace(/^\s+-\s+/, '').trim().replace(/^["']|["']$/g, '');
      const prev = entries[entries.length - 1];
      prev[1] = prev[1] ? prev[1] + ', ' + item : item;
    } else {
      // 非标准 YAML frontmatter（例如两个紧邻的分隔线段落），放弃提取按普通 Markdown 解析
      return null;
    }
  }
  if (!entries.length) return null;
  return {
    entries,
    endLineIndex: endIdx,
    lineStart: 1,
    lineEnd: endIdx + 1
  };
}

function isLikelyCurrencySpan(rawInner) {
  const trimmed = rawInner.trim();
  if (!trimmed) return true;
  // 含有 LaTeX 命令、花括号、上下标或等号时必定是数学公式
  if (/\\[A-Za-z%_{}]|[{}^_=]/.test(trimmed)) return false;
  // 形如 "$100 and "、"$100 或 "、"$100，投标人：" 的货币金额加正文文字
  if (/^\d[\d,.]*(?:\s+[A-Za-z\u4e00-\u9fff]|[\u4e00-\u9fff，。；：、！？])/.test(trimmed)) {
    return true;
  }
  // 两端带空格但内容只是多词纯英文句子且无任何数学运算符（如 "$ foo bar baz $"）
  const hasEdgeSpace = rawInner[0] === ' ' || rawInner[0] === '\t' ||
    rawInner[rawInner.length - 1] === ' ' || rawInner[rawInner.length - 1] === '\t';
  if (hasEdgeSpace && /^[A-Za-z]+(?:\s+[A-Za-z]+){2,}$/.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * 在非代码块行中，将表格行里数学公式内部的未转义竖线 `|` 替换为 `\vert `，防止拆碎 GFM 表格单元格。
 */
function protectPipesInTableMath(lines) {
  let inFence = null;
  return lines.map(line => {
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (!inFence) inFence = { ch: fence[1][0], len: fence[1].length };
      else if (line.match(new RegExp('^ {0,3}' + inFence.ch + '{' + inFence.len + ',}\\s*$'))) inFence = null;
      return line;
    }
    if (inFence || !line.includes('|') || (!line.includes('$') && !line.includes('\\('))) return line;
    return line
      .replace(/\\\((.+?)\\\)/g, (m, inner) => '\\(' + inner.replace(/(?<!\\)\|/g, '\\vert ') + '\\)')
      .replace(/(?<!\\|\$)\$(?!\$)((?:\\.|[^$\\])+?)(?<!\\|\$)\$(?!\$|\d)/g, (m, inner) =>
        isLikelyCurrencySpan(inner) ? m : '$' + inner.replace(/(?<!\\)\|/g, '\\vert ') + '$'
      );
  });
}

/**
 * markdown-it 块级数学公式规则：支持 $$...$$ 与 \[...\]（单行或多行）。
 */
function mathBlockPlugin(md) {
  md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
    const startPos = state.bMarks[startLine] + state.tShift[startLine];
    const maxPos = state.eMarks[startLine];
    if (startPos + 2 > maxPos) return false;

    const src = state.src;
    const head2 = src.slice(startPos, startPos + 2);
    let closeDelim = '';
    if (head2 === '$$') closeDelim = '$$';
    else if (head2 === '\\[') closeDelim = '\\]';
    else return false;

    let firstLineRest = src.slice(startPos + 2, maxPos);
    // 若同一行包含闭合符且其后只有空白，则按单行块级公式处理
    const sameLineClose = firstLineRest.indexOf(closeDelim);
    if (sameLineClose !== -1) {
      const after = firstLineRest.slice(sameLineClose + 2).trim();
      if (after === '') {
        if (silent) return true;
        const token = state.push('math_block', 'div', 0);
        token.block = true;
        token.content = firstLineRest.slice(0, sameLineClose);
        token.map = [startLine, startLine + 1];
        state.line = startLine + 1;
        return true;
      }
      // 同一行闭合后仍有其他文字（如 `$$a$$ 文字`），交由段落内联公式处理
      return false;
    }

    let nextLine = startLine;
    let found = false;
    const lines = [firstLineRest];

    while (++nextLine < endLine) {
      const lStart = state.bMarks[nextLine] + state.tShift[nextLine];
      const lMax = state.eMarks[nextLine];
      const lineText = src.slice(lStart, lMax);
      const trimmed = lineText.trimEnd();
      if (trimmed.endsWith(closeDelim)) {
        const cutPos = trimmed.length - closeDelim.length;
        // 确保不是被反斜杠转义的 \$
        if (closeDelim === '$$' && cutPos > 0 && trimmed[cutPos - 1] === '\\') {
          lines.push(lineText);
          continue;
        }
        lines.push(trimmed.slice(0, cutPos));
        found = true;
        break;
      }
      lines.push(lineText);
    }

    if (!found) return false;
    if (silent) return true;

    const token = state.push('math_block', 'div', 0);
    token.block = true;
    token.content = lines.join('\n');
    token.map = [startLine, nextLine + 1];
    state.line = nextLine + 1;
    return true;
  }, {
    alt: ['paragraph', 'reference', 'blockquote', 'list']
  });

  // [TOC] / [[toc]] 独立目录宏
  md.block.ruler.before('paragraph', 'toc_macro', (state, startLine, endLine, silent) => {
    const startPos = state.bMarks[startLine] + state.tShift[startLine];
    const maxPos = state.eMarks[startLine];
    const lineText = state.src.slice(startPos, maxPos).trim();
    if (!/^\[?\[toc\]\]?$/i.test(lineText)) return false;
    if (silent) return true;
    const token = state.push('toc_inline', 'nav', 0);
    token.block = true;
    token.map = [startLine, startLine + 1];
    state.line = startLine + 1;
    return true;
  });
}

/**
 * markdown-it 行内数学公式与 ==高亮== 规则：支持 $$...$$、\[...\]、\(...\)、$...$、==...==。
 */
function mathAndMarkInlinePlugin(md) {
  md.inline.ruler.before('escape', 'math_inline', (state, silent) => {
    const src = state.src;
    const pos = state.pos;
    const max = state.posMax;

    // 1) \(...\) 或 \[...\]
    if (src[pos] === '\\' && pos + 3 < max && (src[pos + 1] === '(' || src[pos + 1] === '[')) {
      const isDisplay = src[pos + 1] === '[';
      const closeSeq = isDisplay ? '\\]' : '\\)';
      const end = src.indexOf(closeSeq, pos + 2);
      if (end !== -1 && end > pos + 2) {
        if (!silent) {
          const token = state.push(isDisplay ? 'math_inline_display' : 'math_inline', 'span', 0);
          token.content = src.slice(pos + 2, end);
        }
        state.pos = end + 2;
        return true;
      }
    }

    if (src[pos] !== '$') return false;
    if (pos > 0 && src[pos - 1] === '\\') return false;

    // 2) 行内 $$...$$
    if (pos + 3 < max && src[pos + 1] === '$') {
      let searchFrom = pos + 2;
      while (searchFrom < max) {
        const end = src.indexOf('$$', searchFrom);
        if (end === -1) return false;
        if (src[end - 1] !== '\\') {
          const content = src.slice(pos + 2, end);
          if (content.trim()) {
            if (!silent) {
              const token = state.push('math_inline_display', 'span', 0);
              token.content = content;
            }
            state.pos = end + 2;
            return true;
          }
          return false;
        }
        searchFrom = end + 2;
      }
      return false;
    }

    // 3) 单美元符 $...$（兼容 OCR/LaTeX 常见的带空格 `$ \underline{...} $`，同时过滤 `$100 and $200` / `$10-$20` 货币）
    const nextCh = src[pos + 1];
    if (!nextCh || nextCh === '\n' || nextCh === '$') {
      return false;
    }

    let i = pos + 1;
    while (i < max) {
      if (src[i] === '\\') {
        i += 2;
        continue;
      }
      if (src[i] === '`') return false; // 不跨越行内代码反引号
      if (src[i] === '$') {
        const rawInner = src.slice(pos + 1, i);
        const trimmed = rawInner.trim();
        const afterCh = i + 1 < max ? src[i + 1] : '';
        // 含换行时仅允许明确包含 LaTeX 命令/花括号的跨行行内公式
        const newlineOk = !rawInner.includes('\n') || (/\\[A-Za-z]|[{}^_]/.test(trimmed) && !rawInner.includes('\n\n'));
        if (
          trimmed &&
          newlineOk &&
          afterCh !== '$' &&
          !(afterCh >= '0' && afterCh <= '9') &&
          !isLikelyCurrencySpan(rawInner)
        ) {
          if (!silent) {
            const token = state.push('math_inline', 'span', 0);
            token.content = trimmed;
          }
          state.pos = i + 1;
          return true;
        }
        // TeX 单美元公式内部不可能出现未转义的 $，首个未转义 $ 不合法时直接放弃，避免吞噬后续公式
        return false;
      }
      i++;
    }
    return false;
  });

  // ==高亮文字==
  md.inline.ruler.before('emphasis', 'mark_highlight', (state, silent) => {
    const src = state.src;
    const pos = state.pos;
    if (src[pos] !== '=' || src[pos + 1] !== '=') return false;
    if (src[pos + 2] === '=' || src[pos + 2] === ' ' || !src[pos + 2]) return false;
    const close = src.indexOf('==', pos + 2);
    if (close === -1 || src[close - 1] === ' ' || src[close - 1] === '\n') return false;
    const inner = src.slice(pos + 2, close);
    if (!inner || inner.includes('\n')) return false;
    if (!silent) {
      state.push('mark_open', 'mark', 1);
      const textTok = state.push('text', '', 0);
      textTok.content = inner;
      state.push('mark_close', 'mark', -1);
    }
    state.pos = close + 2;
    return true;
  });
}

/**
 * GitHub Alerts (> [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION]) 与任务列表 (- [x] / - [ ]) 规则。
 */
function gfmEnhancementsPlugin(md) {
  md.core.ruler.after('inline', 'gfm_alerts_and_tasks', state => {
    const tokens = state.tokens;

    // 1) GitHub Alerts
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== 'blockquote_open') continue;
      // 找到对应的 blockquote_close
      let depth = 1;
      let closeIdx = -1;
      for (let j = i + 1; j < tokens.length; j++) {
        if (tokens[j].type === 'blockquote_open') depth++;
        else if (tokens[j].type === 'blockquote_close') {
          depth--;
          if (depth === 0) { closeIdx = j; break; }
        }
      }
      if (closeIdx === -1 || i + 2 >= closeIdx) continue;
      if (tokens[i + 1].type !== 'paragraph_open' || tokens[i + 2].type !== 'inline') continue;

      const inlineTok = tokens[i + 2];
      const match = inlineTok.content.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i);
      if (!match) continue;

      const kind = match[1].toLowerCase();
      tokens[i].type = 'alert_open';
      tokens[i].tag = 'div';
      tokens[i].meta = { kind, title: ALERT_TITLES[kind] || kind.toUpperCase() };
      tokens[closeIdx].type = 'alert_close';
      tokens[closeIdx].tag = 'div';

      // 从首段移除 `[!TIP]` 标记行
      const rest = inlineTok.content.slice(match[0].length);
      if (!rest.trim()) {
        // 整段只有 [!TIP]，移除该空段落
        tokens.splice(i + 1, 3);
      } else {
        inlineTok.content = rest;
        if (inlineTok.children && inlineTok.children.length) {
          // 重新解析首段剩余行内 token
          const newChildren = [];
          state.md.inline.parse(rest, state.md, state.env, newChildren);
          inlineTok.children = newChildren;
        }
      }
    }

    // 2) GFM 任务列表 (- [ ] / - [x])
    for (let i = 2; i < tokens.length; i++) {
      if (tokens[i].type !== 'inline') continue;
      if (tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
      const inlineTok = tokens[i];
      const firstChild = inlineTok.children?.[0];
      if (!firstChild || firstChild.type !== 'text') continue;
      const m = firstChild.content.match(/^\[([ xX])\](?:[ \t]+|$)/);
      if (!m) continue;

      const checked = m[1].toLowerCase() === 'x';
      firstChild.content = firstChild.content.slice(m[0].length);
      inlineTok.content = inlineTok.content.replace(/^\[([ xX])\](?:[ \t]+|$)/, '');

      const cbToken = new state.Token('task_checkbox', 'input', 0);
      cbToken.meta = { checked };
      inlineTok.children.unshift(cbToken);

      tokens[i - 2].attrJoin('class', 'md-task-item');
      // 向上寻找最近的 bullet_list_open / ordered_list_open
      let listDepth = 0;
      for (let k = i - 3; k >= 0; k--) {
        if (tokens[k].type === 'bullet_list_close' || tokens[k].type === 'ordered_list_close') listDepth++;
        else if (tokens[k].type === 'bullet_list_open' || tokens[k].type === 'ordered_list_open') {
          if (listDepth === 0) {
            tokens[k].attrJoin('class', 'md-task-list');
            break;
          }
          listDepth--;
        }
      }
    }
  });
}

function createMarkdownEngine() {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: false
  });
  md.linkify.set({ fuzzyEmail: false });
  md.use(footnotePlugin);
  md.use(mathBlockPlugin);
  md.use(mathAndMarkInlinePlugin);
  md.use(gfmEnhancementsPlugin);
  return md;
}

const mdEngine = createMarkdownEngine();

function createNonce() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex;
}

function makeSlot(env, trustedHtml) {
  const id = env.slots.length;
  env.slots.push(trustedHtml);
  return 'MDSLOT_' + env.nonce + '_' + id + '_END';
}

function restoreSlots(sanitizedHtml, env) {
  if (!env.slots.length) return sanitizedHtml;
  const re = new RegExp('MDSLOT_' + env.nonce + '_(\\d+)_END', 'g');
  return sanitizedHtml.replace(re, (_, idx) => env.slots[Number(idx)] ?? '');
}

function buildMermaidCardHtml(rawCode, tok, env) {
  env.hasMermaid = true;
  const trimmed = rawCode.trim();
  const cachedSvg = mermaidSvgCache.get(trimmed);
  const renderedClass = cachedSvg ? ' md-mermaid-rendered' : '';
  const dlHidden = cachedSvg ? '' : ' hidden';
  const stageInner = cachedSvg
    ? cachedSvg
    : '<div class="md-mermaid-loading">正在渲染 Mermaid 图表…</div>';
  const attrs = formatTokenLineAndDiffAttrs(tok, env, 'md-mermaid-block' + renderedClass);

  return '<div' + attrs + '>' +
    '<div class="md-code-head md-mermaid-head">' +
    '<span class="md-code-lang">mermaid</span>' +
    '<div class="md-code-actions">' +
    '<button type="button" class="md-mermaid-toggle" aria-pressed="false">查看源码</button>' +
    '<button type="button" class="md-mermaid-svg-dl"' + dlHidden + '>下载 SVG</button>' +
    '<button type="button" class="md-code-copy">复制代码</button>' +
    '</div>' +
    '</div>' +
    '<div class="md-mermaid-stage">' + stageInner + '</div>' +
    '<pre class="md-mermaid-raw" hidden><code>' + escapeHtml(rawCode) + '</code></pre>' +
    '</div>';
}

function buildCodeCardHtml(rawCode, lang, tok, env) {
  const label = lang ? escapeHtml(lang) : '代码';
  const highlighted = highlightCode(rawCode.replace(/\n$/, ''), lang);
  const attrs = formatTokenLineAndDiffAttrs(tok, env, 'md-code-block');
  return '<div' + attrs + '>' +
    '<div class="md-code-head">' +
    '<span class="md-code-lang">' + label + '</span>' +
    '<div class="md-code-actions">' +
    '<button type="button" class="md-code-copy">复制代码</button>' +
    '</div>' +
    '</div>' +
    '<pre><code class="hljs">' + highlighted + '</code></pre>' +
    '</div>';
}

function buildFrontmatterHtml(fm, diffClass = '') {
  const cls = ['md-frontmatter', diffClass].filter(Boolean).join(' ');
  const rows = fm.entries.map(([k, v]) =>
    '<div class="md-fm-item"><dt>' + escapeHtml(k) + '</dt><dd>' + escapeHtml(v) + '</dd></div>'
  ).join('');
  return '<div class="' + cls + '" data-line-start="' + fm.lineStart + '" data-line-end="' + fm.lineEnd + '">' +
    '<dl class="md-fm-grid">' + rows + '</dl>' +
    '</div>';
}

function buildInlineTocHtml(headings) {
  if (!headings.length) return '';
  const items = headings.map(h =>
    '<li class="md-inline-toc-item level-' + h.level + '">' +
    '<a href="#' + escapeHtml(h.id) + '">' + escapeHtml(h.text || '(无标题)') + '</a>' +
    '</li>'
  ).join('');
  return '<nav class="md-inline-toc" aria-label="文档目录">' +
    '<div class="md-inline-toc-title">目录</div>' +
    '<ul>' + items + '</ul>' +
    '</nav>';
}

// 配置自定义渲染规则
mdEngine.renderer.rules.math_inline = (tokens, idx, opts, env) =>
  makeSlot(env, renderKatexSafe(tokens[idx].content, false));

mdEngine.renderer.rules.math_inline_display = (tokens, idx, opts, env) =>
  makeSlot(env, '<span class="md-math-inline-block">' + renderKatexSafe(tokens[idx].content, true) + '</span>');

mdEngine.renderer.rules.math_block = (tokens, idx, opts, env) => {
  const tok = tokens[idx];
  const lineAttr = formatTokenLineAndDiffAttrs(tok, env, 'md-math-block');
  return makeSlot(env, '<div' + lineAttr + '>' + renderKatexSafe(tok.content, true) + '</div>');
};

mdEngine.renderer.rules.task_checkbox = (tokens, idx, opts, env) => {
  const checked = tokens[idx].meta?.checked ? ' checked' : '';
  return makeSlot(env, '<input type="checkbox" disabled' + checked + ' aria-label="任务项"> ');
};

mdEngine.renderer.rules.alert_open = (tokens, idx, opts, env) => {
  const tok = tokens[idx];
  const { kind, title } = tok.meta;
  const lineAttr = formatTokenLineAndDiffAttrs(tok, env, 'md-alert md-alert-' + kind);
  return '<div' + lineAttr + '><div class="md-alert-title">' + escapeHtml(title) + '</div>';
};

mdEngine.renderer.rules.alert_close = () => '</div>\n';

mdEngine.renderer.rules.toc_inline = (tokens, idx, opts, env) => 'MDTOC_' + env.nonce + '_END';

mdEngine.renderer.rules.fence = (tokens, idx, opts, env) => {
  const tok = tokens[idx];
  const info = (tok.info || '').trim();
  const lang = info.split(/\s+/)[0].toLowerCase();
  if (lang === 'mermaid') {
    return makeSlot(env, buildMermaidCardHtml(tok.content, tok, env));
  }
  if (MATH_FENCE_LANGS.has(lang)) {
    const lineAttr = formatTokenLineAndDiffAttrs(tok, env, 'md-math-block');
    return makeSlot(env, '<div' + lineAttr + '>' + renderKatexSafe(tok.content, true) + '</div>');
  }
  return makeSlot(env, buildCodeCardHtml(tok.content, lang, tok, env));
};

mdEngine.renderer.rules.code_block = (tokens, idx, opts, env) => {
  const tok = tokens[idx];
  return makeSlot(env, buildCodeCardHtml(tok.content, '', tok, env));
};

function replaceMathInHtmlTextSegment(text, env) {
  if (!text || (!text.includes('$') && !text.includes('\\(') && !text.includes('\\['))) return text;
  let out = text;
  // 块级 $$...$$ 与 \[...\]
  out = out.replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g, (m, tex) =>
    tex.trim() ? makeSlot(env, '<span class="md-math-inline-block">' + renderKatexSafe(tex, true) + '</span>') : m
  );
  out = out.replace(/\\\[([\s\S]+?)\\\]/g, (m, tex) =>
    tex.trim() ? makeSlot(env, '<span class="md-math-inline-block">' + renderKatexSafe(tex, true) + '</span>') : m
  );
  // 行内 \(...\)
  out = out.replace(/\\\(([\s\S]+?)\\\)/g, (m, tex) =>
    tex.trim() ? makeSlot(env, renderKatexSafe(tex, false)) : m
  );
  // 行内 $...$（含带空格的 `$ \underline{...} $`）
  out = out.replace(/(?<!\\|\$)\$(?!\$)((?:\\.|[^$\\\n])+?)(?<!\\|\$)\$(?!\$|\d)/g, (m, inner) => {
    if (isLikelyCurrencySpan(inner)) return m;
    return makeSlot(env, renderKatexSafe(inner, false));
  });
  return out;
}

function renderMathInsideRawHtml(rawHtml, env) {
  if (!rawHtml.includes('$') && !rawHtml.includes('\\(') && !rawHtml.includes('\\[')) return rawHtml;
  // 跳过 HTML 注释、<code/pre/script/style> 块及所有 HTML 标签属性，仅在纯文本节点中解析公式
  const tokenRe = /(<!--[\s\S]*?-->|<(?:code|pre|script|style)\b[^>]*>[\s\S]*?<\/(?:code|pre|script|style)>|<[^>]+>)/gi;
  const parts = rawHtml.split(tokenRe);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = replaceMathInHtmlTextSegment(parts[i], env);
  }
  return parts.join('');
}

// 支持 <details><summary>...</summary>内部无空行直接写 Markdown</details>、<pre class="mermaid"> 以及 HTML 表格/块内的数学公式
mdEngine.renderer.rules.html_block = (tokens, idx, opts, env) => {
  const tok = tokens[idx];
  const raw = tok.content;
  const mermaidPre = raw.match(/^\s*<(?:pre|div)\s+class=["'][^"']*\bmermaid\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:pre|div)>\s*$/i);
  if (mermaidPre) {
    return makeSlot(env, buildMermaidCardHtml(decodeEntities(mermaidPre[1]), tok, env));
  }
  // <details> 内部紧贴 </summary>（含单行与多行写法）的 Markdown 与公式递归解析
  const detailsMatch = raw.match(/^(\s*<details\b[^>]*>\s*<summary\b[^>]*>[\s\S]*?<\/summary>)\s*([\s\S]+?)\s*(<\/details>\s*)$/i);
  if (detailsMatch && !env.inDetails) {
    const subEnv = {
      nonce: env.nonce,
      slots: env.slots,
      lineOffset: 0,
      lineDiffMap: null,
      hasMermaid: false,
      inDetails: true
    };
    const innerRendered = mdEngine.render(detailsMatch[2], subEnv);
    if (subEnv.hasMermaid) env.hasMermaid = true;
    return replaceMathInHtmlTextSegment(detailsMatch[1], env) + '\n' + innerRendered + '\n' + detailsMatch[3];
  }
  return renderMathInsideRawHtml(raw, env);
};

// 为表格外包裹横向滚动容器，支持宽表格不撑破页面
const defaultTableOpen = mdEngine.renderer.rules.table_open ||
  ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
const defaultTableClose = mdEngine.renderer.rules.table_close ||
  ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));

mdEngine.renderer.rules.table_open = (tokens, idx, options, env, self) => {
  const lineAttr = formatTokenLineAndDiffAttrs(tokens[idx], env, 'md-table-wrap');
  // 清除 table 自身重复的 diff class
  return '<div' + lineAttr + '>' + defaultTableOpen(tokens, idx, options, env, self);
};
mdEngine.renderer.rules.table_close = (tokens, idx, options, env, self) =>
  defaultTableClose(tokens, idx, options, env, self) + '</div>';

function computeDiffClass(lineStart, lineEnd, lineDiffMap) {
  if (!lineDiffMap || !lineStart) return '';
  let cls = '';
  const end = Math.max(lineStart, lineEnd || lineStart);
  for (let ln = lineStart; ln <= end; ln++) {
    const hit = lineDiffMap.get(ln);
    if (hit) {
      cls = hit;
      if (hit === 'md-diff-mod') break;
    }
  }
  return cls;
}

function formatTokenLineAndDiffAttrs(token, env, baseClass = '') {
  let lineStart = 0;
  let lineEnd = 0;
  if (token.map) {
    lineStart = token.map[0] + 1 + (env.lineOffset || 0);
    lineEnd = Math.max(lineStart, token.map[1] + (env.lineOffset || 0));
  }
  const diffCls = computeDiffClass(lineStart, lineEnd, env.lineDiffMap);
  const fullClass = [baseClass, diffCls].filter(Boolean).join(' ');
  const clsAttr = fullClass ? ' class="' + fullClass + '"' : '';
  const lineAttr = lineStart
    ? ' data-line-start="' + lineStart + '" data-line-end="' + lineEnd + '"'
    : '';
  return clsAttr + lineAttr;
}

// 为常规块级开标签挂载 data-line-start / data-line-end 和 diff 高亮类名
for (const ruleName of ['paragraph_open', 'heading_open', 'blockquote_open', 'bullet_list_open', 'ordered_list_open', 'hr']) {
  const fallback = mdEngine.renderer.rules[ruleName] ||
    ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
  mdEngine.renderer.rules[ruleName] = (tokens, idx, options, env, self) => {
    const tok = tokens[idx];
    if (tok.map && tok.level === 0) {
      const lineStart = tok.map[0] + 1 + (env.lineOffset || 0);
      const lineEnd = Math.max(lineStart, tok.map[1] + (env.lineOffset || 0));
      tok.attrSet('data-line-start', String(lineStart));
      tok.attrSet('data-line-end', String(lineEnd));
      const diffCls = computeDiffClass(lineStart, lineEnd, env.lineDiffMap);
      if (diffCls) tok.attrJoin('class', diffCls);
    }
    return fallback(tokens, idx, options, env, self);
  };
}

function buildExternalImageCardHtml(alt, url) {
  const altEsc = escapeHtml(alt || '外部图片');
  const urlEsc = escapeHtml(url);
  return '<span class="md-ext-img">' +
    '<span class="md-ext-img-label">图片：' + altEsc + '</span>' +
    '<a href="' + urlEsc + '" target="_blank" rel="noopener noreferrer">查看原图 ↗</a>' +
    '</span>';
}

const PURIFY_CONFIG = {
  ADD_TAGS: [
    'center', 'font', 'details', 'summary', 'kbd', 'mark', 'ruby', 'rt', 'rp',
    'abbr', 'figure', 'figcaption', 'picture', 'source', 'wbr', 'ins', 'del',
    'sub', 'sup', 'dl', 'dt', 'dd', 'colgroup', 'col', 'caption'
  ],
  ADD_ATTR: [
    'target', 'rel', 'align', 'valign', 'color', 'size', 'face', 'open',
    'colspan', 'rowspan', 'width', 'height', 'start', 'reversed', 'loading',
    'referrerpolicy', 'data-line-start', 'data-line-end', 'aria-label', 'role'
  ],
  FORBID_TAGS: [
    'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
    'form', 'button', 'select', 'textarea', 'option', 'style', 'link', 'meta', 'base'
  ],
  ALLOW_DATA_ATTR: false
};

let purifyHooksInstalled = false;
let currentAllowExternalImages = false;

function ensurePurifyHooks() {
  if (purifyHooksInstalled || !DOMPurify?.isSupported) return;
  purifyHooksInstalled = true;

  DOMPurify.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'input') {
      // 用户原始 HTML 中的 <input> 仅允许 disabled checkbox（防止伪造密码框钓鱼）
      const type = (node.getAttribute?.('type') || '').toLowerCase();
      if (type !== 'checkbox') {
        node.remove?.();
      } else {
        node.setAttribute('disabled', '');
      }
    }
  });

  DOMPurify.addHook('afterSanitizeAttributes', node => {
    if (!node.getAttribute) return;
    if (node.hasAttribute('style')) {
      const cleanStyle = sanitizeInlineStyle(node.getAttribute('style'));
      if (cleanStyle) node.setAttribute('style', cleanStyle);
      else node.removeAttribute('style');
    }
    if (node.tagName === 'A' && node.hasAttribute('href')) {
      const check = sanitizeUrl(node.getAttribute('href'), false);
      if (!check.ok) {
        node.removeAttribute('href');
        node.classList?.add('md-blocked-link');
      } else if (check.external) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') || '';
      const alt = node.getAttribute('alt') || '';
      const check = sanitizeUrl(src, true);
      if (!check.ok) {
        const span = node.ownerDocument.createElement('span');
        span.className = 'md-blocked-img';
        span.textContent = '[已拦截不安全图片：' + (alt || '图片') + ']';
        node.replaceWith(span);
      } else if (check.external && !currentAllowExternalImages) {
        const holder = node.ownerDocument.createElement('span');
        holder.className = 'md-ext-img';
        const label = node.ownerDocument.createElement('span');
        label.className = 'md-ext-img-label';
        label.textContent = '图片：' + (alt || '外链图片');
        const link = node.ownerDocument.createElement('a');
        link.href = check.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = '查看原图 ↗';
        holder.append(label, link);
        node.replaceWith(holder);
      } else {
        node.setAttribute('loading', 'lazy');
        if (check.external) node.setAttribute('referrerpolicy', 'no-referrer');
      }
    }
  });
}

/**
 * Node.js 无 DOM 环境（单元测试）下的确定性 HTML 清洗回退，与浏览器 DOMPurify 策略保持一致。
 */
function sanitizeHtmlFallback(html, allowExternalImages) {
  let out = html
    // 移除危险块标签及其内容
    .replace(/<(script|style|iframe|object|embed|applet|form)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|iframe|object|embed|applet|form|link|meta|base|button|textarea|select)\b[^>]*\/?>/gi, '')
    // 移除所有 on* 事件属性
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // 处理 <a> 链接安全属性
  out = out.replace(/<a\b([^>]*)>/gi, (full, attrs) => {
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!hrefMatch) return full;
    const rawHref = hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '';
    const check = sanitizeUrl(rawHref, false);
    if (!check.ok) {
      const stripped = attrs.replace(/\bhref\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      return '<a class="md-blocked-link"' + stripped + '>';
    }
    if (check.external && !/\brel\s*=/i.test(attrs)) {
      return '<a' + attrs + ' target="_blank" rel="noopener noreferrer">';
    }
    return full;
  });

  // 处理 <img> 安全与外链隐私模式
  out = out.replace(/<img\b([^>]*?)\/?>/gi, (full, attrs) => {
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const altMatch = attrs.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const rawSrc = srcMatch ? (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '') : '';
    const alt = altMatch ? (altMatch[1] ?? altMatch[2] ?? '') : '';
    const check = sanitizeUrl(rawSrc, true);
    if (!check.ok) {
      return '<span class="md-blocked-img">[已拦截不安全图片：' + escapeHtml(alt || '图片') + ']</span>';
    }
    if (check.external && !allowExternalImages) {
      return buildExternalImageCardHtml(alt, check.url);
    }
    return '<img' + attrs + ' loading="lazy">';
  });

  return out;
}

function sanitizeUserHtml(html, allowExternalImages) {
  if (DOMPurify?.isSupported) {
    ensurePurifyHooks();
    currentAllowExternalImages = Boolean(allowExternalImages);
    return DOMPurify.sanitize(html, PURIFY_CONFIG);
  }
  return sanitizeHtmlFallback(html, allowExternalImages);
}

function extractPlainHeadingText(inlineToken) {
  if (!inlineToken?.children) return (inlineToken?.content || '').trim();
  let text = '';
  for (const child of inlineToken.children) {
    if (child.type === 'text' || child.type === 'code_inline' || child.type === 'math_inline') {
      text += child.content;
    } else if (child.type === 'html_inline') {
      text += '';
    }
  }
  return text.trim() || inlineToken.content.replace(/<[^>]+>/g, '').trim();
}

/**
 * 将顶层 token 序列切分为独立的顶层语义块（供大文档分批渲染、行号定位与单元测试使用）。
 */
function groupTopLevelTokens(tokens, lineOffset) {
  const groups = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.nesting === 1) {
      let depth = 1;
      let j = i + 1;
      while (j < tokens.length && depth > 0) {
        depth += tokens[j].nesting;
        j++;
      }
      const slice = tokens.slice(i, j);
      const lineStart = tok.map ? tok.map[0] + 1 + lineOffset : 0;
      const lineEnd = tok.map ? Math.max(lineStart, tok.map[1] + lineOffset) : lineStart;
      groups.push({
        type: tok.type.replace(/_open$/, ''),
        tokens: slice,
        lineStart,
        lineEnd
      });
      i = j;
    } else {
      const lineStart = tok.map ? tok.map[0] + 1 + lineOffset : 0;
      const lineEnd = tok.map ? Math.max(lineStart, tok.map[1] + lineOffset) : lineStart;
      groups.push({
        type: tok.type,
        tokens: [tok],
        lineStart,
        lineEnd
      });
      i++;
    }
  }
  return groups;
}

/**
 * 解析 Markdown 文档，返回分块渲染列表、标题大纲及统计信息。
 */
export function parseMarkdown(source, options = {}) {
  const { allowExternalImages = false, lineDiffMap = null } = options;
  const normalized = String(source ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return { blocks: [], headings: [], lineCount: normalized ? normalized.split('\n').length : 0, hasMermaid: false };
  }

  const rawLines = normalized.split('\n');
  const fm = extractFrontmatter(rawLines);
  const bodyLines = fm ? rawLines.slice(fm.endLineIndex + 1) : rawLines;
  const lineOffset = fm ? fm.endLineIndex + 1 : 0;
  const preparedBody = protectPipesInTableMath(bodyLines).join('\n');

  const env = {
    nonce: createNonce(),
    slots: [],
    lineOffset,
    lineDiffMap,
    hasMermaid: false,
    docId: 'md'
  };

  const tokens = mdEngine.parse(preparedBody, env);
  const headings = [];
  const usedSlugs = new Set();

  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type === 'heading_open') {
      const level = Number(tokens[i].tag.slice(1)) || 1;
      const inlineTok = tokens[i + 1];
      const text = extractPlainHeadingText(inlineTok);
      const id = slugify(text, usedSlugs);
      const line = tokens[i].map ? tokens[i].map[0] + 1 + lineOffset : 1;
      tokens[i].attrSet('id', id);
      headings.push({ level, text, id, line });
    }
  }

  const tocMarker = 'MDTOC_' + env.nonce + '_END';
  const tocHtml = buildInlineTocHtml(headings);
  const groups = groupTopLevelTokens(tokens, lineOffset);
  const blocks = [];

  if (fm) {
    const fmDiff = computeDiffClass(fm.lineStart, fm.lineEnd, lineDiffMap);
    blocks.push({
      type: 'frontmatter',
      lineStart: fm.lineStart,
      lineEnd: fm.lineEnd,
      html: buildFrontmatterHtml(fm, fmDiff)
    });
  }

  for (const g of groups) {
    const rawGroupHtml = mdEngine.renderer.render(g.tokens, mdEngine.options, env);
    let clean = sanitizeUserHtml(rawGroupHtml, allowExternalImages);
    if (clean.includes(tocMarker)) {
      clean = clean.split(tocMarker).join(tocHtml);
    }
    clean = restoreSlots(clean, env);
    blocks.push({
      type: g.type,
      lineStart: g.lineStart,
      lineEnd: g.lineEnd,
      html: clean
    });
  }

  return {
    blocks,
    headings,
    lineCount: rawLines.length,
    hasMermaid: env.hasMermaid
  };
}

/**
 * 一次性高效渲染整篇 Markdown 为安全 HTML。
 */
export function renderMarkdown(source, options = {}) {
  const { allowExternalImages = false, lineDiffMap = null, maxBlocks = Infinity } = options;
  const normalized = String(source ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return { html: '', headings: [], blockCount: 0, hasMermaid: false };
  }

  // 若需要按块截断（如超大文档的对比预览），走分块拼接
  if (Number.isFinite(maxBlocks)) {
    const doc = parseMarkdown(normalized, { allowExternalImages, lineDiffMap });
    const limit = Math.min(doc.blocks.length, maxBlocks);
    const parts = [];
    for (let i = 0; i < limit; i++) parts.push(doc.blocks[i].html);
    return {
      html: parts.join('\n'),
      headings: doc.headings,
      blockCount: doc.blocks.length,
      truncatedBlocks: doc.blocks.length > limit,
      hasMermaid: doc.hasMermaid
    };
  }

  const rawLines = normalized.split('\n');
  const fm = extractFrontmatter(rawLines);
  const bodyLines = fm ? rawLines.slice(fm.endLineIndex + 1) : rawLines;
  const lineOffset = fm ? fm.endLineIndex + 1 : 0;
  const preparedBody = protectPipesInTableMath(bodyLines).join('\n');

  const env = {
    nonce: createNonce(),
    slots: [],
    lineOffset,
    lineDiffMap,
    hasMermaid: false,
    docId: 'md'
  };

  const tokens = mdEngine.parse(preparedBody, env);
  const headings = [];
  const usedSlugs = new Set();
  let blockCount = fm ? 1 : 0;

  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].level === 0 && tokens[i].nesting >= 0) blockCount++;
    if (tokens[i].type === 'heading_open') {
      const level = Number(tokens[i].tag.slice(1)) || 1;
      const inlineTok = tokens[i + 1];
      const text = extractPlainHeadingText(inlineTok);
      const id = slugify(text, usedSlugs);
      const line = tokens[i].map ? tokens[i].map[0] + 1 + lineOffset : 1;
      tokens[i].attrSet('id', id);
      headings.push({ level, text, id, line });
    }
  }

  const tocMarker = 'MDTOC_' + env.nonce + '_END';
  const rawHtml = mdEngine.renderer.render(tokens, mdEngine.options, env);
  let clean = sanitizeUserHtml(rawHtml, allowExternalImages);
  if (clean.includes(tocMarker)) {
    const tocHtml = buildInlineTocHtml(headings);
    clean = clean.split(tocMarker).join(tocHtml);
  }
  clean = restoreSlots(clean, env);

  if (fm) {
    const fmDiff = computeDiffClass(fm.lineStart, fm.lineEnd, lineDiffMap);
    clean = buildFrontmatterHtml(fm, fmDiff) + '\n' + clean;
  }

  return {
    html: clean,
    headings,
    blockCount,
    hasMermaid: env.hasMermaid || /class=["'][^"']*\bmermaid\b/i.test(clean)
  };
}

export function renderBlock(block) {
  return block?.html || '';
}

export function renderFootnotes() {
  return '';
}

async function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import('./vendor/mermaid.js?v=4').then(mod => {
      const instance = mod.default;
      instance.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: 'neutral',
        fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif'
      });
      return instance;
    }).catch(err => {
      mermaidPromise = null;
      throw err;
    });
  }
  return mermaidPromise;
}

export function warmMermaid() {
  if (typeof window === 'undefined') return;
  const run = () => { loadMermaid().catch(() => {}); };
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 1200 });
  else setTimeout(run, 120);
}

/**
 * 按需加载 Mermaid 并渲染容器内所有未完成的图表块（带缓存与语法错误保护）。
 */
export async function hydrateMermaid(container) {
  if (!container || typeof document === 'undefined') return;

  // 兼容用户在 HTML 块内直接嵌套的 <pre class="mermaid"> 或 <div class="mermaid">
  for (const rawNode of container.querySelectorAll('pre.mermaid, div.mermaid')) {
    if (rawNode.closest('.md-mermaid-block')) continue;
    const code = rawNode.textContent || '';
    const wrapper = document.createElement('div');
    wrapper.innerHTML = buildMermaidCardHtml(code, {}, { hasMermaid: true });
    rawNode.replaceWith(wrapper.firstElementChild);
  }

  const pending = [...container.querySelectorAll('.md-mermaid-block:not(.md-mermaid-rendered)')];
  if (!pending.length) return;

  let mermaid;
  try {
    mermaid = await loadMermaid();
  } catch (error) {
    for (const block of pending) {
      const stage = block.querySelector('.md-mermaid-stage');
      if (stage) {
        stage.innerHTML = '<div class="md-mermaid-error">无法加载 Mermaid 渲染引擎：' +
          escapeHtml(error.message || '请刷新重试') + '</div>';
      }
    }
    return;
  }

  for (const block of pending) {
    if (!block.isConnected) continue;
    const codeEl = block.querySelector('.md-mermaid-raw code');
    const stage = block.querySelector('.md-mermaid-stage');
    const dlBtn = block.querySelector('.md-mermaid-svg-dl');
    const code = (codeEl?.textContent || '').trim();
    if (!stage) continue;

    if (!code) {
      stage.innerHTML = '<div class="md-mermaid-error">空的 Mermaid 图表块</div>';
      block.classList.add('md-mermaid-rendered');
      continue;
    }

    const cached = mermaidSvgCache.get(code);
    if (cached) {
      stage.innerHTML = cached;
      block.classList.add('md-mermaid-rendered');
      if (dlBtn) dlBtn.hidden = false;
      continue;
    }

    const renderId = 'md-mmd-' + (++mermaidIdSeq) + '-' + Date.now().toString(36);
    try {
      const { svg } = await mermaid.render(renderId, code);
      // 清理可能残留的临时沙盒节点
      document.getElementById('d' + renderId)?.remove();
      document.getElementById(renderId)?.closest('[id^="dmd-mmd-"]')?.remove();

      if (mermaidSvgCache.size >= MAX_MERMAID_CACHE) {
        const oldestKey = mermaidSvgCache.keys().next().value;
        mermaidSvgCache.delete(oldestKey);
      }
      mermaidSvgCache.set(code, svg);

      if (block.isConnected) {
        stage.innerHTML = svg;
        block.classList.add('md-mermaid-rendered');
        if (dlBtn) dlBtn.hidden = false;
      }
    } catch (error) {
      document.getElementById('d' + renderId)?.remove();
      document.getElementById(renderId)?.remove();
      if (block.isConnected) {
        const msg = (error?.str || error?.message || 'Mermaid 语法有误').split('\n')[0];
        stage.innerHTML = '<div class="md-mermaid-error">' +
          '<strong>Mermaid 语法错误：</strong>' + escapeHtml(msg) +
          '</div>';
        const rawPre = block.querySelector('.md-mermaid-raw');
        const toggleBtn = block.querySelector('.md-mermaid-toggle');
        if (rawPre) rawPre.hidden = false;
        if (toggleBtn) {
          toggleBtn.setAttribute('aria-pressed', 'true');
          toggleBtn.textContent = '隐藏源码';
        }
        block.classList.add('md-mermaid-rendered');
      }
    }
  }
}
