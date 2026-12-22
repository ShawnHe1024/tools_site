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

test('Markdown 渲染支持 GFM 标题、表格、任务列表、代码高亮、提示块和脚注', () => {
  const md = [
    '# 主标题',
    '',
    '段落含 **粗体**、*斜体*、~~删除线~~、`行内代码` 与脚注[^1]。',
    '',
    '| 名称 | 数值 | 对齐 |',
    '| :--- | ---: | :---: |',
    '| a\\|b | 42 | ok |',
    '',
    '- [x] 已完成',
    '- [ ] 待处理',
    '  - 子项',
    '',
    '> [!TIP]',
    '> 提示内容',
    '',
    '```json',
    '{"id": 1, "ok": true}',
    '```',
    '',
    '[^1]: 脚注说明'
  ].join('\n');

  const { html, headings, blockCount } = renderMarkdown(md);
  assert.equal(headings.length, 1);
  assert.equal(headings[0].text, '主标题');
  assert.ok(blockCount >= 5);
  assert.ok(html.includes('<strong>粗体</strong>'));
  assert.ok(html.includes('<em>斜体</em>'));
  assert.ok(html.includes('<del>删除线</del>'));
  assert.ok(html.includes('<code>行内代码</code>'));
  assert.ok(html.includes('class="align-right"'));
  assert.ok(html.includes('<td class="align-left">a|b</td>'));
  assert.ok(html.includes('class="md-task-list"'));
  assert.ok(html.includes('class="md-alert md-alert-tip"'));
  assert.ok(html.includes('class="tok-key"'));
  assert.ok(html.includes('md-footnotes'));
});

test('Markdown 严格拦截 XSS 注入并保护外部图片隐私', () => {
  const evil = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[点我](javascript:alert(1))',
    '[实体绕过](&#x6A;avascript:alert(1))',
    '![svg](data:image/svg+xml;base64,PHN2Zy8+)',
    '![外链图](https://example.com/pic.png)',
    '![内联图](data:image/png;base64,iVBORw0KGgo=)'
  ].join('\n\n');

  const { html } = renderMarkdown(evil);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(html.includes('md-blocked-img'));
  // 外部图片以隐私卡片渲染，不发出 <img> 外部请求
  assert.ok(html.includes('md-ext-img'));
  assert.ok(!html.includes('<img src="https://example.com'));
  // 安全光栅 data URI 允许本地渲染
  assert.ok(html.includes('<img src="data:image/png;base64,iVBORw0KGgo="'));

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
