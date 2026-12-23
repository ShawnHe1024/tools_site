import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLineIndex,
  countTextStats,
  findNextMatchOffset,
  getLineSnippet,
  offsetToLineCol,
  replaceAllInText,
  replaceSingleMatch,
  searchInText
} from '../sites/tools/search-core.js';
import { parseMarkdown, renderMarkdown, sanitizeUrl } from '../sites/tools/markdown-core.js';
import {
  compareContents,
  diffInlineTokens,
  formatCanonicalJson,
  normalizeJsonNumber,
  parseJsonLossless
} from '../sites/tools/diff-core.js';

test('countTextStats 正确统计 ASCII、中文、Emoji 代理对和字节数', () => {
  const sample = 'abc\n你好😀\n';
  const stats = countTextStats(sample);
  assert.equal(stats.lines, 2);
  assert.equal(stats.chars, [...sample].length);
  assert.equal(stats.bytes, Buffer.byteLength(sample, 'utf8'));
  assert.deepEqual(countTextStats(''), { lines: 0, chars: 0, bytes: 0 });
  assert.equal(countTextStats('single').lines, 1);
});

test('searchInText 支持大小写、全词、正则、零宽保护及大文本索引上限', () => {
  const text = 'Foo foo foobar\nBAR foo_bar\nfoo';
  const ci = searchInText(text, 'foo', { caseSensitive: false });
  assert.equal(ci.count, 5);

  const cs = searchInText(text, 'foo', { caseSensitive: true });
  assert.equal(cs.count, 4);

  const ww = searchInText(text, 'foo', { caseSensitive: false, wholeWord: true });
  assert.equal(ww.count, 3);

  const re = searchInText(text, 'f\\w+', { caseSensitive: true, regex: true });
  assert.equal(re.count, 4);

  // 零宽正则不能死循环
  const zw = searchInText('abc', '^', { regex: true });
  assert.equal(zw.error, '');
  assert.equal(zw.count, 0);

  // 非法正则返回错误提示
  const bad = searchInText('abc', '[unclosed', { regex: true });
  assert.ok(bad.error.includes('正则表达式无效'));

  // 索引截断与按需步进查找
  const many = 'a'.repeat(500);
  const capped = searchInText(many, 'a', { caseSensitive: true }, 100);
  assert.equal(capped.count, 100);
  assert.equal(capped.truncated, true);
  const next = findNextMatchOffset(many, 'a', { caseSensitive: true }, capped.ends[99], false);
  assert.deepEqual(next, { start: 100, end: 101 });
});

test('getLineSnippet 对超长单行压缩 JSON 裁剪上下文不卡顿', () => {
  const longLine = '{"pad":"' + 'x'.repeat(200000) + '","target":"hello","tail":"' + 'y'.repeat(200000) + '"}';
  const starts = buildLineIndex(longLine);
  const pos = longLine.indexOf('hello');
  const loc = offsetToLineCol(starts, longLine.length, pos);
  assert.equal(loc.line, 1);
  assert.equal(loc.col, pos + 1);

  const snippet = getLineSnippet(longLine, starts, pos, pos + 5, 30);
  assert.equal(snippet.match, 'hello');
  assert.equal(snippet.clippedBefore, true);
  assert.equal(snippet.clippedAfter, true);
  assert.ok(snippet.before.length <= 30);
  assert.ok(snippet.after.length <= 30);
});

test('replaceAllInText 区分纯文本字面量与正则分组替换', () => {
  // 纯文本模式中 $1 应按字面保留
  const plain = replaceAllInText('a b a', 'a', '$1', { caseSensitive: true, regex: false });
  assert.equal(plain.count, 2);
  assert.equal(plain.text, '$1 b $1');

  // 正则模式支持 $1 分组
  const re = replaceAllInText('id=12, id=34', 'id=(\\d+)', '[$1]', { regex: true });
  assert.equal(re.count, 2);
  assert.equal(re.text, '[12], [34]');

  const single = replaceSingleMatch('hello world hello', 6, 11, 'world', 'tools', {});
  assert.equal(single.text, 'hello tools hello');
});

test('大文件搜索性能：2 MiB 文本扫描与行索引构建在合理时间内完成', () => {
  const line = '{"id":12345,"name":"sample_record","status":"ok","note":"hello world"}\n';
  const big = line.repeat(30000); // ~2.1 MB
  const t0 = performance.now();
  const idx = buildLineIndex(big);
  const res = searchInText(big, 'sample_record', { caseSensitive: true });
  const elapsed = performance.now() - t0;
  assert.equal(idx.length, 30001);
  assert.equal(res.count, 30000);
  assert.ok(elapsed < 2000, '2 MiB search took ' + elapsed + 'ms');
});

test('Markdown 渲染支持 GFM、HTML 标签、LaTeX 公式、Mermaid 卡片、Frontmatter 与 [TOC]', () => {
  const md = [
    '---',
    'title: 综合规范验证',
    'author: Shawn',
    '---',
    '',
    '[TOC]',
    '',
    '# 主标题',
    '',
    '段落含 **粗体**、*斜体*、~~删除线~~、==高亮==、`行内代码` 与脚注[^1]。',
    '内嵌 HTML：<kbd>Ctrl</kbd>+<kbd>F</kbd>、<u>下划线</u>、<mark>标记</mark>、<span style="color: #c0392b">红字</span>、<font color="green">绿字</font>、H<sub>2</sub>O、x<sup>2</sup>。',
    '',
    '<details open><summary>展开折叠内容</summary>单行紧贴 **Markdown 列表** 与公式 $e^{i\\pi} + 1 = 0$</details>',
    '',
    '价格与公式共存：$100 或 $200，区间 $10-$20，转义 \\$99，公式 $a_1 + a_2 = b$ 与 \\(\\alpha + \\beta\\) 及化学式 $\\ce{H2O}$。',
    '',
    '$$',
    '\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}',
    '$$',
    '',
    '\\[',
    'M = \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}',
    '\\]',
    '',
    '```math',
    '\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}',
    '```',
    '',
    '| 名称 | 数值 | 公式 |',
    '| :--- | ---: | :---: |',
    '| a\\|b | 42 | $|x| + |y|$ |',
    '',
    '- [x] 已完成',
    '- [ ] 待处理',
    '  - 子项',
    '',
    '> [!TIP]',
    '> 提示第一行',
    '> - 提示内列表',
    '',
    '```json',
    '{"id": 1, "ok": true}',
    '```',
    '',
    '```mermaid',
    'flowchart LR',
    '  A[输入] --> B[渲染]',
    '```',
    '',
    '[^1]: 脚注说明'
  ].join('\n');

  const { html, headings, blockCount, hasMermaid } = renderMarkdown(md);
  assert.equal(headings.length, 1);
  assert.equal(headings[0].text, '主标题');
  assert.equal(headings[0].line, 8);
  assert.equal(hasMermaid, true);
  assert.ok(blockCount >= 10);
  assert.ok(html.includes('md-frontmatter') && html.includes('综合规范验证'));
  assert.ok(html.includes('md-inline-toc'));
  assert.ok(html.includes('<strong>粗体</strong>'));
  assert.ok(html.includes('<em>斜体</em>'));
  assert.ok(html.includes('<s>删除线</s>'));
  assert.ok(html.includes('<mark>高亮</mark>'));
  assert.ok(html.includes('<code>行内代码</code>'));
  assert.ok(html.includes('<kbd>Ctrl</kbd>') && html.includes('<u>下划线</u>') && html.includes('<font color="green">绿字</font>'));
  assert.ok(html.includes('<details open>') && html.includes('<summary>展开折叠内容</summary>') && html.includes('<strong>Markdown 列表</strong>'));
  assert.ok(html.includes('$100 或 $200，区间 $10-$20，转义 $99'));
  assert.ok(html.includes('class="katex"') && html.includes('class="katex-display"') && html.includes('mtable'));
  assert.ok(html.includes('style="text-align:right"') && html.includes('>a|b</td>'));
  assert.ok(html.includes('md-task-list') && html.includes('md-task-item'));
  assert.ok(html.includes('class="md-alert md-alert-tip"') && html.includes('<li>提示内列表</li>'));
  assert.ok(html.includes('hljs') && html.includes('hljs-attr'));
  assert.ok(html.includes('md-mermaid-block'));
  assert.ok(html.includes('footnotes') && html.includes('脚注说明'));
  // 确保 <details> 递归渲染不会把外层脚注重复注入一份
  assert.equal((html.match(/class="footnotes"/g) || []).length, 1);

  // 确保渲染态对比下代码块与 Mermaid 卡片将 md-diff-mod 合并到同一个 class 属性中
  const diffMarked = renderMarkdown('```mermaid\nA-->B\n```\n\n```js\nconst a = 1;\n```', {
    lineDiffMap: new Map([[2, 'md-diff-mod'], [6, 'md-diff-add']])
  });
  assert.ok(diffMarked.html.includes('class="md-mermaid-block md-diff-mod"'));
  assert.ok(diffMarked.html.includes('class="md-code-block md-diff-add"'));
});

test('Markdown 支持 OCR / 文档提取常见的带空格 $ \\underline{...} $ 行内公式与 HTML 表格内公式', () => {
  const ocrDoc = [
    '投标人： $ \\underline{\\text{北京京科盛华科技有限公司}} $ （盖单位章）',
    '',
    '法定代表人(单位负责人)或委托代理人： $ \\underline{\\text{王杨}} $(签字)',
    '',
    '$ \\underline{2026} $年 $ \\underline{5} $月 $ \\underline{30} $日',
    '',
    '投标报价：$100,000 元，折扣后 $ 95\\% $。',
    '',
    '<table><tr><td>工期</td><td>$ \\underline{180} $ 日历天</td></tr></table>'
  ].join('\n');

  const { html } = renderMarkdown(ocrDoc);
  // 所有 7 处 $ \underline{...} $ / $ 95\% $ 均应由 KaTeX 渲染，不应残留裸 `$ \underline`
  assert.ok(!html.includes('$ \\underline'));
  assert.ok(!html.includes('$ 95'));
  assert.equal((html.match(/class="katex"/g) || []).length, 7);
  assert.ok(html.includes('北京京科盛华科技有限公司'));
  assert.ok(html.includes('王杨'));
  // 货币 $100,000 元 保持原样不被误吞
  assert.ok(html.includes('$100,000 元'));
});

test('Markdown 严格拦截 XSS 注入并支持外链图片隐私开关', () => {
  const evil = [
    '<script>alert(1)</script>',
    '<img src=x onerror="alert(1)">',
    '<iframe src="https://evil.example"></iframe>',
    '<a href="javascript:alert(1)">危险HTML链接</a>',
    '<img src="javascript:alert(1)" alt="危险HTML图">',
    '[点我](javascript:alert(1))',
    '[实体绕过](&#x6A;avascript:alert(1))',
    '![外链图](https://example.com/pic.png)',
    '<img src="https://example.com/html-pic.png" alt="HTML外链图" width="120">',
    '![内联图](data:image/png;base64,iVBORw0KGgo=)'
  ].join('\n\n');

  const { html } = renderMarkdown(evil, { allowExternalImages: false });
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<iframe'));
  assert.ok(!html.includes('onerror='));
  assert.ok(!/href\s*=\s*["']?javascript:/i.test(html));
  assert.ok(!/src\s*=\s*["']?javascript:/i.test(html));
  assert.ok(html.includes('md-blocked-link'));
  assert.ok(html.includes('md-blocked-img'));
  // 默认隐私模式下，Markdown 和 HTML 的外链图片均转为隐私卡片，不发出 <img> 外部请求
  assert.ok(html.includes('md-ext-img'));
  assert.ok(!html.includes('<img src="https://example.com'));
  // 安全光栅 data URI 允许本地渲染
  assert.ok(html.includes('data:image/png;base64,iVBORw0KGgo='));

  // 用户主动开启外链图片开关后，允许 https 外链图片加载但依然拦截 XSS
  const { html: withExt } = renderMarkdown(evil, { allowExternalImages: true });
  assert.ok(withExt.includes('https://example.com/pic.png'));
  assert.ok(withExt.includes('https://example.com/html-pic.png'));
  assert.ok(!withExt.includes('<script') && !withExt.includes('onerror='));

  assert.equal(sanitizeUrl('vbscript:msgbox(1)').ok, false);
  assert.equal(sanitizeUrl('java\tscript:alert(1)').ok, false);
  assert.equal(sanitizeUrl('https://tools.hexiangup.com').ok, true);

  // 块级行号信息完整
  const parsed = parseMarkdown('# A\n\npara 1\npara 2');
  assert.equal(parsed.blocks[0].lineStart, 1);
  assert.equal(parsed.blocks[1].lineStart, 3);
  assert.equal(parsed.blocks[1].lineEnd, 4);
});

test('JSON 无损语义对比保留大整数精度并识别键顺序与缩进差异', () => {
  const a = '{"b": 2, "a": 9007199254740993, "num": 1.0}';
  const b = '{\n  "a": 9007199254740993,\n  "b": 2,\n  "num": 1\n}';
  const same = compareContents(a, b, 'json', { mode: 'semantic' });
  assert.equal(same.exactIdentical, false);
  assert.equal(same.consistent, true);
  assert.equal(same.formatOnly, true);
  assert.equal(same.jsonPathDiffs.length, 0);

  // 大整数末尾差 1 必须检出差异
  const diffBigInt = compareContents(
    '{"id": 9007199254740993}',
    '{"id": 9007199254740992}',
    'json',
    { mode: 'semantic' }
  );
  assert.equal(diffBigInt.consistent, false);
  assert.equal(diffBigInt.jsonPathDiffs.length, 1);
  assert.equal(diffBigInt.jsonPathDiffs[0].path, '$.id');
  assert.equal(diffBigInt.jsonPathDiffs[0].left, '9007199254740993');
  assert.equal(diffBigInt.jsonPathDiffs[0].right, '9007199254740992');

  // 数值归一化
  assert.equal(normalizeJsonNumber('1.000'), '1');
  assert.equal(normalizeJsonNumber('1e2'), '1e2');
  assert.equal(normalizeJsonNumber('100'), '1e2');
  assert.equal(formatCanonicalJson(parseJsonLossless('{"z":1,"a":2}'), false), '{"a":2,"z":1}');

  // 语法错误提示
  const bad = compareContents('{bad}', '{}', 'json', { mode: 'semantic' });
  assert.ok(bad.error.includes('不是有效 JSON'));
});

test('JSONL 支持按行语义对比与按字段匹配对比', () => {
  const left = '{"b":2,"a":1}\n{"id":2,"name":"Bob"}\n';
  const right = '{"a":1, "b":2}\n{"name":"Bob","id":2}\n';
  const sem = compareContents(left, right, 'jsonl', { mode: 'semantic' });
  assert.equal(sem.consistent, true);
  assert.equal(sem.formatOnly, true);

  // 乱序记录按 id 字段匹配
  const l2 = '{"id":1,"v":"old"}\n{"id":2,"v":"same"}\n{"id":3,"v":"removed"}';
  const r2 = '{"id":2,"v":"same"}\n{"id":1,"v":"new"}\n{"id":4,"v":"added"}';
  const keyed = compareContents(l2, r2, 'jsonl', { mode: 'key', keyField: 'id' });
  assert.equal(keyed.consistent, false);
  assert.equal(keyed.stats.equalLines, 1);
  assert.equal(keyed.stats.modifiedLines, 1);
  assert.equal(keyed.stats.removedLines, 1);
  assert.equal(keyed.stats.addedLines, 1);
  assert.ok(keyed.jsonPathDiffs.some(d => d.path === 'id=1.v' && d.kind === 'changed'));
});

test('文本与 Markdown 对比支持一致性检测、CRLF 检测、忽略选项、行内差异与大文件回退', () => {
  const exact = compareContents('hello\nworld', 'hello\nworld', 'text');
  assert.equal(exact.exactIdentical, true);
  assert.equal(exact.consistent, true);

  const crlf = compareContents('a\r\nb', 'a\nb', 'text', { ignoreLineEndings: true });
  assert.equal(crlf.exactIdentical, false);
  assert.equal(crlf.consistent, true);
  assert.equal(crlf.lineEndingOnly, true);

  const wsCase = compareContents('  Hello  ', 'hello', 'text', { ignoreWhitespace: true, ignoreCase: true });
  assert.equal(wsCase.consistent, true);

  const mdDiff = compareContents('# Title\nhello old world', '# Title\nhello new world', 'markdown');
  assert.equal(mdDiff.consistent, false);
  assert.equal(mdDiff.stats.modifiedLines, 1);
  const inline = diffInlineTokens('hello old world', 'hello new world');
  assert.ok(inline.left.some(s => s.changed && s.text === 'old'));
  assert.ok(inline.right.some(s => s.changed && s.text === 'new'));

  // 大行数局部修改与大规模分歧均能快速完成
  const base = Array.from({ length: 15000 }, (_, i) => 'line ' + i);
  const edited = [...base];
  edited[7500] = 'line 7500 changed';
  edited.splice(12000, 0, 'inserted line');
  const t0 = performance.now();
  const bigRes = compareContents(base.join('\n'), edited.join('\n'), 'text');
  assert.equal(bigRes.stats.modifiedLines, 1);
  assert.equal(bigRes.stats.addedLines, 1);
  assert.ok(performance.now() - t0 < 2000);
});
