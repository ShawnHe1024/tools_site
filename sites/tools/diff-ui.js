// 多格式内容对比控制器：支持文本、JSON、JSONL、Markdown 一致性检测、可选差异高亮、
// 双侧搜索、大文件流式比对、分页差异表与 Markdown 渲染态对比。
import { compareContents, diffInlineTokens } from './diff-core.js?v=4';
import { hydrateMermaid, renderMarkdown } from './markdown-core.js?v=6';
import { countTextStats } from './search-core.js?v=4';
import { attachEditorSearch } from './search-ui.js?v=4';

const LARGE_LIMIT = 20 * 1024 * 1024;
const WORKER_DIFF_THRESHOLD = 100 * 1024;
const ROWS_PER_PAGE = 200;
const CONTEXT_LINES = 2;

const FORMAT_MODES = {
  text: [
    { value: 'raw', label: '逐行对比' }
  ],
  json: [
    { value: 'semantic', label: '语义对比（忽略缩进与键序）' },
    { value: 'raw', label: '原文逐行对比' }
  ],
  jsonl: [
    { value: 'semantic', label: '按行语义对比' },
    { value: 'key', label: '按字段匹配对比' },
    { value: 'raw', label: '原文逐行对比' }
  ],
  markdown: [
    { value: 'raw', label: '源码逐行对比' },
    { value: 'rendered', label: '渲染预览对比' }
  ]
};

function formatBytes(size) {
  if (size >= 2 ** 30) return (fileSize => fileSize)((size / 2 ** 30).toFixed(2) + ' GiB');
  if (size >= 2 ** 20) return (size / 2 ** 20).toFixed(1) + ' MiB';
  if (size >= 1024) return (size / 1024).toFixed(1) + ' KiB';
  return size + ' B';
}

function appendInlineSegments(container, segments, tagName) {
  container.replaceChildren();
  if (!segments.length) return;
  for (const seg of segments) {
    if (seg.changed) {
      const el = document.createElement(tagName);
      el.textContent = seg.text;
      container.append(el);
    } else {
      container.append(seg.text);
    }
  }
}

export function initDiffPanel({ panel, copyText, report }) {
  const find = sel => panel.querySelector(sel);

  const formatSelect = find('.diff-format');
  const modeSelect = find('.diff-mode');
  const keyFieldInput = find('.diff-key-field');
  const runBtn = find('.diff-run');
  const cancelBtn = find('.diff-cancel');
  const swapBtn = find('.diff-swap');
  const clearAllBtn = find('.diff-clear-all');
  const collapseInputsBtn = find('.diff-toggle-inputs');
  const fullscreenBtn = find('.diff-fullscreen');
  const inputsGrid = find('.diff-inputs');
  const forceLargeBox = find('.diff-force-large');

  const progressWrap = find('.diff-progress');
  const progressBar = find('.diff-progress progress');
  const progressText = find('.diff-progress-text');

  const resultPanel = find('.diff-result');
  const banner = find('.diff-banner');
  const highlightToggle = find('.diff-highlight-toggle');
  const onlyDiffToggle = find('.diff-only-toggle');
  const ignoreEolToggle = find('.diff-ignore-eol');
  const ignoreWsToggle = find('.diff-ignore-ws');
  const ignoreCaseToggle = find('.diff-ignore-case');
  const textOptsWrap = find('.diff-text-opts');
  const viewSwitchWrap = find('.diff-view-switch');
  const hunkPrevBtn = find('.diff-hunk-prev');
  const hunkNextBtn = find('.diff-hunk-next');
  const hunkPosEl = find('.diff-hunk-pos');
  const copyDiffBtn = find('.diff-copy-report');

  const jsonPathsWrap = find('.diff-json-paths');
  const jsonPathsSummary = find('.diff-json-paths summary');
  const jsonPathsList = find('.diff-json-paths-list');

  const diffViewport = find('.diff-viewport');
  const diffTableWrap = find('.diff-table-wrap');
  const diffRenderedWrap = find('.diff-rendered-wrap');
  const diffPager = find('.diff-pager');
  const pagerPrev = find('.diff-page-prev');
  const pagerNext = find('.diff-page-next');
  const pagerInput = find('.diff-page-input');
  const pagerTotal = find('.diff-page-total');

  let worker = null;
  let seq = 0;
  let busy = false;
  let lastResult = null;
  let displayEntries = [];
  let currentPage = 1;
  let activeHunk = -1;
  let layoutMode = 'split'; // 'split' | 'unified'
  let compareStarted = 0;

  // 双侧输入管理（A / B 均内置大文件友好搜索与拖放）
  const sides = {};
  for (const key of ['left', 'right']) {
    const box = find('[data-side="' + key + '"]');
    const area = box.querySelector('textarea');
    const fileInput = box.querySelector('input[type=file]');
    const nameEl = box.querySelector('.filename');
    const statsEl = box.querySelector('.side-stats');
    const largeBadge = box.querySelector('.side-large-badge');
    const pad = box.querySelector('.pad');
    let largeFile = null;
    let statsTimer = null;

    const searchCtrl = attachEditorSearch({
      container: box,
      textarea: area,
      mountBefore: pad,
      toggleButton: box.querySelector('.side-search'),
      allowReplace: false,
      onStatus: (msg, err) => report(panel, msg, err)
    });

    const updateStats = () => {
      if (largeFile) {
        statsEl.textContent = '大文件流式模式 · ' + formatBytes(largeFile.size);
        return;
      }
      const { lines, chars, bytes } = countTextStats(area.value);
      statsEl.textContent = lines.toLocaleString() + ' 行 · ' + chars.toLocaleString() + ' 字符 · ' + bytes.toLocaleString() + ' 字节';
    };

    const scheduleStats = () => {
      clearTimeout(statsTimer);
      if (area.value.length < 150000) updateStats();
      else statsTimer = setTimeout(updateStats, 180);
    };

    const setLargeFile = file => {
      largeFile = file;
      if (file) {
        area.value = '';
        pad.hidden = true;
        largeBadge.hidden = false;
        largeBadge.querySelector('.side-large-name').textContent = file.name + ' (' + formatBytes(file.size) + ')';
        nameEl.textContent = file.name;
      } else {
        pad.hidden = false;
        largeBadge.hidden = true;
      }
      searchCtrl.notifyContentChanged();
      updateStats();
    };

    const setText = (text, name = '') => {
      setLargeFile(null);
      area.value = text;
      nameEl.textContent = name;
      searchCtrl.notifyContentChanged();
      updateStats();
    };

    area.oninput = () => {
      searchCtrl.notifyContentChanged();
      scheduleStats();
    };

    box.querySelector('.side-clear').onclick = () => {
      setText('', '');
      report(panel, '');
    };
    largeBadge.querySelector('.side-large-clear').onclick = () => {
      setText('', '');
      report(panel, '');
    };

    const reader = new FileReader();
    reader.onerror = () => report(panel, '无法读取文件 · ' + reader.error.message, true);

    const detectFormatFromName = fileName => {
      const dot = fileName.lastIndexOf('.');
      const ext = dot >= 0 ? fileName.slice(dot).toLowerCase() : '';
      if (ext === '.json') return 'json';
      if (ext === '.jsonl') return 'jsonl';
      if (ext === '.md' || ext === '.markdown' || ext === '.mdx') return 'markdown';
      if (ext === '.txt') return 'text';
      return null;
    };

    const openFile = files => {
      reader.abort();
      if (files.length !== 1) return report(panel, '请一次选择一个文件。', true);
      const file = files[0];
      const detected = detectFormatFromName(file.name);
      // 若另一侧为空，自动识别格式
      const other = sides[key === 'left' ? 'right' : 'left'];
      if (detected && !other?.hasContent()) {
        formatSelect.value = detected;
        syncFormatControls();
      }
      if (file.size > LARGE_LIMIT || forceLargeBox.checked) {
        setLargeFile(file);
        report(panel, '已加载大文件 ' + file.name + '，对比时将启用后台流式逐行比对');
        return;
      }
      reader.onload = () => {
        let source;
        try {
          source = new TextDecoder('utf-8', { fatal: true }).decode(reader.result);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          return report(panel, '无法按 UTF-8 解码，请先将文件另存为 UTF-8。', true);
        }
        setText(source, file.name);
        report(panel, '已载入 ' + file.name);
      };
      reader.readAsArrayBuffer(file);
    };

    box.querySelector('.side-open').onclick = () => fileInput.click();
    fileInput.onchange = () => {
      if (fileInput.files.length) openFile(fileInput.files);
      fileInput.value = '';
    };
    box.ondragover = event => {
      if (event.dataTransfer.types.includes('Files')) box.classList.add('dragging');
    };
    box.ondragleave = event => {
      if (!box.contains(event.relatedTarget)) box.classList.remove('dragging');
    };
    box.ondrop = event => {
      box.classList.remove('dragging');
      if (event.dataTransfer.files.length) openFile(event.dataTransfer.files);
    };

    sides[key] = {
      box,
      area,
      nameEl,
      searchCtrl,
      getLargeFile: () => largeFile,
      getText: () => area.value,
      getName: () => nameEl.textContent,
      hasContent: () => Boolean(largeFile || area.value.length),
      setLargeFile,
      setText,
      updateStats
    };
    updateStats();
  }

  function syncFormatControls() {
    const fmt = formatSelect.value;
    const prevMode = modeSelect.value;
    const modes = FORMAT_MODES[fmt] || FORMAT_MODES.text;
    modeSelect.replaceChildren();
    for (const m of modes) {
      const opt = document.createElement('option');
      opt.value = m.value;
      opt.textContent = m.label;
      modeSelect.append(opt);
    }
    if (modes.some(m => m.value === prevMode)) modeSelect.value = prevMode;
    syncModeControls();
  }

  function syncModeControls() {
    const fmt = formatSelect.value;
    const mode = modeSelect.value;
    keyFieldInput.hidden = !(fmt === 'jsonl' && mode === 'key');
    const isTextLike = fmt === 'text' || fmt === 'markdown' || mode === 'raw';
    textOptsWrap.hidden = !isTextLike;
  }

  let pendingFallback = null;

  function resetWorker() {
    if (worker) {
      worker.terminate();
      worker = null;
    }
  }

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker(new URL('./diff-worker.js?v=4', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.id !== seq) return;
      if (data.type === 'progress') {
        progressBar.value = Math.round(data.fraction * 100);
        progressText.textContent = '流式对比中 ' + Math.round(data.fraction * 100) + '% · 已扫描 ' +
          data.linesChecked.toLocaleString() + ' 行 · 已发现 ' + data.diffCount.toLocaleString() + ' 处差异';
      } else if (data.type === 'done') {
        pendingFallback = null;
        setBusy(false);
        const elapsed = ((performance.now() - compareStarted) / 1000).toFixed(2);
        lastResult = { ...data.result, elapsed };
        renderResult(true);
      } else if (data.type === 'cancelled') {
        pendingFallback = null;
        setBusy(false);
        report(panel, '已取消对比');
      } else if (data.type === 'error') {
        pendingFallback = null;
        setBusy(false);
        report(panel, data.message || '对比失败', true);
      }
    };
    worker.onerror = event => {
      resetWorker();
      const fb = pendingFallback;
      pendingFallback = null;
      if (fb) {
        try {
          const result = compareContents(fb.leftText, fb.rightText, fb.format, fb.options);
          setBusy(false);
          if (result.error) return report(panel, result.error, true);
          const elapsed = ((performance.now() - compareStarted) / 1000).toFixed(2);
          lastResult = { ...result, elapsed };
          renderResult(true);
          return;
        } catch (err) {
          setBusy(false);
          return report(panel, err.message || '对比失败', true);
        }
      }
      setBusy(false);
      report(panel, event.message || '后台对比线程异常，请重试。', true);
    };
    return worker;
  }

  function setBusy(state) {
    busy = state;
    runBtn.disabled = state;
    cancelBtn.hidden = !state;
    progressWrap.hidden = !state;
    if (state) {
      progressBar.value = 0;
      progressText.textContent = '正在分析差异…';
    }
  }

  function runCompare() {
    const leftFile = sides.left.getLargeFile();
    const rightFile = sides.right.getLargeFile();
    const leftText = sides.left.getText();
    const rightText = sides.right.getText();

    if (!leftFile && !rightFile && !leftText && !rightText) {
      return report(panel, '请先在基准 A 和对比 B 中粘贴内容或拖入文件。', true);
    }

    const fmt = formatSelect.value;
    const mode = modeSelect.value;
    if (fmt === 'jsonl' && mode === 'key' && !keyFieldInput.value.trim()) {
      keyFieldInput.focus();
      return report(panel, '请先填写用于匹配的顶层字段名（例如 id）。', true);
    }

    report(panel, '');
    const id = ++seq;
    compareStarted = performance.now();

    const options = {
      mode: mode === 'rendered' ? 'raw' : mode,
      keyField: keyFieldInput.value.trim(),
      ignoreLineEndings: ignoreEolToggle.checked,
      ignoreWhitespace: ignoreWsToggle.checked,
      ignoreCase: ignoreCaseToggle.checked
    };

    if (leftFile || rightFile) {
      pendingFallback = null;
      if (fmt === 'json' && mode === 'semantic') {
        report(panel, '超大 JSON 文件流式对比将按逐行原文校验一致性。');
      }
      setBusy(true);
      ensureWorker().postMessage({
        type: 'compareFiles',
        id,
        leftSource: leftFile || leftText,
        rightSource: rightFile || rightText,
        format: fmt,
        options
      });
      return;
    }

    // 常规中小型输入直接本地毫秒级计算；大文本走后台 Worker 避免阻塞界面
    if (leftText.length + rightText.length < WORKER_DIFF_THRESHOLD || typeof Worker === 'undefined') {
      try {
        const result = compareContents(leftText, rightText, fmt, options);
        if (result.error) return report(panel, result.error, true);
        const elapsed = ((performance.now() - compareStarted) / 1000).toFixed(2);
        lastResult = { ...result, elapsed };
        renderResult(true);
      } catch (err) {
        report(panel, err.message || '对比失败', true);
      }
      return;
    }

    pendingFallback = { leftText, rightText, format: fmt, options };
    setBusy(true);
    ensureWorker().postMessage({
      type: 'compare',
      id,
      leftText,
      rightText,
      format: fmt,
      options
    });
  }

  function buildDisplayEntries(rows) {
    if (!onlyDiffToggle.checked) {
      return rows.map((row, idx) => ({ kind: 'row', row, rowIndex: idx }));
    }
    const n = rows.length;
    const keep = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (rows[i].type !== 'equal') {
        const from = Math.max(0, i - CONTEXT_LINES);
        const to = Math.min(n - 1, i + CONTEXT_LINES);
        for (let j = from; j <= to; j++) keep[j] = 1;
      }
    }
    const entries = [];
    let skipped = 0;
    for (let i = 0; i < n; i++) {
      if (keep[i]) {
        if (skipped > 0) {
          entries.push({ kind: 'gap', count: skipped });
          skipped = 0;
        }
        entries.push({ kind: 'row', row: rows[i], rowIndex: i });
      } else {
        skipped++;
      }
    }
    if (skipped > 0) entries.push({ kind: 'gap', count: skipped });
    return entries;
  }

  function updateHighlightClass() {
    diffViewport.classList.toggle('diff-highlighted', highlightToggle.checked);
  }

  function renderBanner(res) {
    const s = res.stats;
    banner.classList.remove('is-same', 'is-semantic', 'is-diff');
    let title = '';
    let detail = '';

    if (res.exactIdentical) {
      banner.classList.add('is-same');
      title = '两份内容完全一致';
      detail = '共 ' + s.leftLines.toLocaleString() + ' 行 · 耗时 ' + res.elapsed + ' 秒';
    } else if (res.consistent) {
      banner.classList.add('is-semantic');
      if (res.format === 'json') title = 'JSON 语义完全一致（仅格式、空白或键顺序不同）';
      else if (res.format === 'jsonl') title = 'JSONL 逻辑一致（仅格式、键序或记录顺序不同）';
      else if (res.lineEndingOnly) title = '内容一致（仅换行符 CRLF / LF 不同）';
      else title = '按当前忽略规则判定为一致';
      detail = '基准 ' + s.leftLines.toLocaleString() + ' 行 · 对比 ' + s.rightLines.toLocaleString() + ' 行 · 耗时 ' + res.elapsed + ' 秒';
    } else {
      banner.classList.add('is-diff');
      const diffTotal = s.addedLines + s.removedLines + s.modifiedLines;
      title = '内容不一致 · 发现 ' + diffTotal.toLocaleString() + ' 处行差异';
      detail = '新增 +' + s.addedLines.toLocaleString() +
        ' · 删除 -' + s.removedLines.toLocaleString() +
        ' · 修改 ~' + s.modifiedLines.toLocaleString() +
        ' · 相同 ' + s.equalLines.toLocaleString() + ' 行 · 耗时 ' + res.elapsed + ' 秒';
    }

    if (res.invalidLines && (res.invalidLines.left || res.invalidLines.right)) {
      detail += ' · 无效 JSONL 行（A: ' + res.invalidLines.left + ', B: ' + res.invalidLines.right + '）';
    }
    if (res.streaming && res.truncatedRows) {
      detail += ' · 大文件模式仅展示前 ' + res.maxStreamRows.toLocaleString() + ' 条差异';
    }

    banner.replaceChildren();
    const strong = document.createElement('strong');
    strong.textContent = title;
    const span = document.createElement('span');
    span.textContent = detail;
    banner.append(strong, span);
  }

  function renderJsonPaths(res) {
    if (!res.jsonPathDiffs || !res.jsonPathDiffs.length) {
      jsonPathsWrap.hidden = true;
      return;
    }
    jsonPathsWrap.hidden = false;
    const more = res.jsonPathDiffTotal > res.jsonPathDiffs.length
      ? '（已展示前 ' + res.jsonPathDiffs.length + ' 项）'
      : '';
    jsonPathsSummary.textContent = '结构化字段差异：共 ' + res.jsonPathDiffTotal.toLocaleString() + ' 处' + more;
    const frag = document.createDocumentFragment();
    const kindLabels = { added: '新增', removed: '删除', changed: '修改' };
    for (const item of res.jsonPathDiffs) {
      const row = document.createElement('div');
      row.className = 'diff-path-item kind-' + item.kind;
      const badge = document.createElement('span');
      badge.className = 'diff-path-kind';
      badge.textContent = kindLabels[item.kind] || item.kind;
      const pathEl = document.createElement('code');
      pathEl.className = 'diff-path-key';
      pathEl.textContent = item.path;
      const vals = document.createElement('span');
      vals.className = 'diff-path-vals';
      if (item.kind === 'added') {
        const ins = document.createElement('ins');
        ins.textContent = item.right;
        vals.append(ins);
      } else if (item.kind === 'removed') {
        const del = document.createElement('del');
        del.textContent = item.left;
        vals.append(del);
      } else {
        const del = document.createElement('del');
        del.textContent = item.left;
        const arrow = document.createTextNode(' → ');
        const ins = document.createElement('ins');
        ins.textContent = item.right;
        vals.append(del, arrow, ins);
      }
      row.append(badge, pathEl, vals);
      frag.append(row);
    }
    jsonPathsList.replaceChildren(frag);
  }

  function renderTablePage() {
    if (!lastResult) return;
    const total = displayEntries.length;
    const totalPages = Math.max(1, Math.ceil(total / ROWS_PER_PAGE));
    currentPage = Math.min(totalPages, Math.max(1, currentPage));
    const from = (currentPage - 1) * ROWS_PER_PAGE;
    const to = Math.min(total, from + ROWS_PER_PAGE);

    const table = document.createElement('table');
    table.className = 'diff-table diff-layout-' + layoutMode;
    const tbody = document.createElement('tbody');

    if (total === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = layoutMode === 'split' ? 4 : 3;
      td.className = 'diff-empty-cell';
      td.textContent = lastResult.consistent ? '没有差异行。取消勾选“仅看差异”可查看完整内容。' : '无可显示的行。';
      tr.append(td);
      tbody.append(tr);
    }

    const activeRowStart = activeHunk >= 0 && lastResult.hunks[activeHunk]
      ? lastResult.hunks[activeHunk].start
      : -1;

    for (let i = from; i < to; i++) {
      const entry = displayEntries[i];
      if (entry.kind === 'gap') {
        const tr = document.createElement('tr');
        tr.className = 'diff-gap-row';
        const td = document.createElement('td');
        td.colSpan = layoutMode === 'split' ? 4 : 3;
        td.textContent = '⋯ 已折叠 ' + entry.count.toLocaleString() + ' 行相同内容 ⋯';
        tr.append(td);
        tbody.append(tr);
        continue;
      }

      const row = entry.row;
      const isFocused = entry.rowIndex === activeRowStart;

      if (layoutMode === 'split') {
        const tr = document.createElement('tr');
        tr.className = 'diff-row type-' + row.type + (isFocused ? ' hunk-active' : '');
        tr.dataset.rowIndex = String(entry.rowIndex);

        const lnA = document.createElement('td');
        lnA.className = 'diff-ln';
        lnA.textContent = row.leftLine ?? '';

        const codeA = document.createElement('td');
        codeA.className = 'diff-code diff-left';

        const lnB = document.createElement('td');
        lnB.className = 'diff-ln';
        lnB.textContent = row.rightLine ?? '';

        const codeB = document.createElement('td');
        codeB.className = 'diff-code diff-right';

        if (row.type === 'modify') {
          const inline = diffInlineTokens(row.left, row.right);
          appendInlineSegments(codeA, inline.left, 'del');
          appendInlineSegments(codeB, inline.right, 'ins');
        } else {
          codeA.textContent = row.left;
          codeB.textContent = row.right;
        }
        tr.append(lnA, codeA, lnB, codeB);
        tbody.append(tr);
      } else {
        // 合并视图（Unified）
        if (row.type === 'modify') {
          const inline = diffInlineTokens(row.left, row.right);
          const trDel = document.createElement('tr');
          trDel.className = 'diff-row type-delete' + (isFocused ? ' hunk-active' : '');
          trDel.dataset.rowIndex = String(entry.rowIndex);
          const l1 = document.createElement('td'); l1.className = 'diff-ln'; l1.textContent = row.leftLine ?? '';
          const l2 = document.createElement('td'); l2.className = 'diff-ln'; l2.textContent = '';
          const c1 = document.createElement('td'); c1.className = 'diff-code diff-left';
          const sign1 = document.createElement('span'); sign1.className = 'diff-sign'; sign1.textContent = '- ';
          const body1 = document.createElement('span');
          appendInlineSegments(body1, inline.left, 'del');
          c1.append(sign1, body1);
          trDel.append(l1, l2, c1);

          const trIns = document.createElement('tr');
          trIns.className = 'diff-row type-insert';
          const l3 = document.createElement('td'); l3.className = 'diff-ln'; l3.textContent = '';
          const l4 = document.createElement('td'); l4.className = 'diff-ln'; l4.textContent = row.rightLine ?? '';
          const c2 = document.createElement('td'); c2.className = 'diff-code diff-right';
          const sign2 = document.createElement('span'); sign2.className = 'diff-sign'; sign2.textContent = '+ ';
          const body2 = document.createElement('span');
          appendInlineSegments(body2, inline.right, 'ins');
          c2.append(sign2, body2);
          trIns.append(l3, l4, c2);

          tbody.append(trDel, trIns);
        } else {
          const tr = document.createElement('tr');
          tr.className = 'diff-row type-' + row.type + (isFocused ? ' hunk-active' : '');
          tr.dataset.rowIndex = String(entry.rowIndex);
          const l1 = document.createElement('td'); l1.className = 'diff-ln'; l1.textContent = row.leftLine ?? '';
          const l2 = document.createElement('td'); l2.className = 'diff-ln'; l2.textContent = row.rightLine ?? '';
          const code = document.createElement('td');
          code.className = 'diff-code ' + (row.type === 'delete' ? 'diff-left' : row.type === 'insert' ? 'diff-right' : '');
          const sign = document.createElement('span');
          sign.className = 'diff-sign';
          sign.textContent = row.type === 'delete' ? '- ' : row.type === 'insert' ? '+ ' : '  ';
          code.append(sign, row.type === 'insert' ? row.right : row.left);
          tr.append(l1, l2, code);
          tbody.append(tr);
        }
      }
    }

    table.append(tbody);
    diffTableWrap.replaceChildren(table);
    diffTableWrap.scrollTop = 0;

    diffPager.hidden = totalPages <= 1;
    pagerInput.value = String(currentPage);
    pagerInput.max = String(totalPages);
    pagerTotal.textContent = '/ ' + totalPages.toLocaleString() + ' 页（共 ' + total.toLocaleString() + ' 行）';
    pagerPrev.disabled = currentPage <= 1;
    pagerNext.disabled = currentPage >= totalPages;
  }

  function renderMarkdownDiffView(res) {
    const leftChanged = new Map();
    const rightChanged = new Map();
    for (const row of res.rows) {
      if (row.type === 'delete' && row.leftLine) leftChanged.set(row.leftLine, 'md-diff-del');
      else if (row.type === 'insert' && row.rightLine) rightChanged.set(row.rightLine, 'md-diff-add');
      else if (row.type === 'modify') {
        if (row.leftLine) leftChanged.set(row.leftLine, 'md-diff-mod');
        if (row.rightLine) rightChanged.set(row.rightLine, 'md-diff-mod');
      }
    }

    const renderSide = (source, changedMap) => {
      const out = renderMarkdown(source, { lineDiffMap: changedMap, maxBlocks: 500 });
      let html = out.html || '<p class="md-empty">（空内容）</p>';
      if (out.truncatedBlocks) {
        html += '\n<p class="md-empty">文档较大，渲染对比展示前 500 个内容块。完整差异可切换“源码逐行对比”分页查看。</p>';
      }
      return { html, hasMermaid: out.hasMermaid };
    };

    const leftPane = diffRenderedWrap.querySelector('.diff-md-left .md-preview');
    const rightPane = diffRenderedWrap.querySelector('.diff-md-right .md-preview');
    const leftOut = renderSide(sides.left.getText(), leftChanged);
    const rightOut = renderSide(sides.right.getText(), rightChanged);
    leftPane.innerHTML = leftOut.html;
    rightPane.innerHTML = rightOut.html;
    if (leftOut.hasMermaid || rightOut.hasMermaid) {
      hydrateMermaid(diffRenderedWrap);
    }
  }

  function updateHunkUI() {
    const count = lastResult?.hunks?.length || 0;
    hunkPrevBtn.disabled = hunkNextBtn.disabled = count === 0;
    if (!count) hunkPosEl.textContent = '0 处差异';
    else hunkPosEl.textContent = (activeHunk >= 0 ? activeHunk + 1 : 0) + ' / ' + count.toLocaleString();
  }

  function jumpToHunk(idx) {
    if (!lastResult || !lastResult.hunks.length) return;
    const count = lastResult.hunks.length;
    activeHunk = (idx + count) % count;
    const targetRowIdx = lastResult.hunks[activeHunk].start;
    updateHunkUI();

    const isRenderedMd = formatSelect.value === 'markdown' && modeSelect.value === 'rendered' && !lastResult.streaming;
    if (isRenderedMd) {
      const targetRow = lastResult.rows[targetRowIdx];
      const line = targetRow.leftLine || targetRow.rightLine || 1;
      const pane = targetRow.leftLine
        ? diffRenderedWrap.querySelector('.diff-md-left')
        : diffRenderedWrap.querySelector('.diff-md-right');
      const block = [...pane.querySelectorAll('[data-line-start]')].find(el =>
        Number(el.dataset.lineStart) <= line && Number(el.dataset.lineEnd) >= line
      );
      if (block) block.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const pos = displayEntries.findIndex(e => e.kind === 'row' && e.rowIndex === targetRowIdx);
    if (pos === -1) return;
    currentPage = Math.floor(pos / ROWS_PER_PAGE) + 1;
    renderTablePage();
    const rowEl = diffTableWrap.querySelector('[data-row-index="' + targetRowIdx + '"]');
    if (rowEl) rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderResult(scrollToResult = false) {
    if (!lastResult) return;
    resultPanel.hidden = false;
    renderBanner(lastResult);
    renderJsonPaths(lastResult);
    updateHighlightClass();

    const isRenderedMd = formatSelect.value === 'markdown' && modeSelect.value === 'rendered' && !lastResult.streaming;
    viewSwitchWrap.hidden = isRenderedMd;
    onlyDiffToggle.closest('label').hidden = isRenderedMd || lastResult.streaming;

    activeHunk = lastResult.hunks.length ? 0 : -1;
    updateHunkUI();

    if (isRenderedMd) {
      diffTableWrap.hidden = true;
      diffPager.hidden = true;
      diffRenderedWrap.hidden = false;
      renderMarkdownDiffView(lastResult);
    } else {
      diffRenderedWrap.hidden = true;
      diffTableWrap.hidden = false;
      displayEntries = buildDisplayEntries(lastResult.rows);
      currentPage = 1;
      renderTablePage();
    }
    if (scrollToResult) {
      resultPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function buildUnifiedReport() {
    if (!lastResult) return '';
    const lines = [
      '--- 基准 A: ' + (sides.left.getName() || '未命名'),
      '+++ 对比 B: ' + (sides.right.getName() || '未命名')
    ];
    for (const row of lastResult.rows) {
      if (row.type === 'equal') lines.push('  ' + row.left);
      else if (row.type === 'delete') lines.push('- ' + row.left);
      else if (row.type === 'insert') lines.push('+ ' + row.right);
      else {
        lines.push('- ' + row.left);
        lines.push('+ ' + row.right);
      }
      if (lines.length > 50000) {
        lines.push('...（差异超过 50,000 行，导出已截断）');
        break;
      }
    }
    return lines.join('\n');
  }

  // 事件绑定
  formatSelect.onchange = () => {
    syncFormatControls();
    if (lastResult) runCompare();
  };
  modeSelect.onchange = () => {
    syncModeControls();
    if (lastResult) runCompare();
  };
  runBtn.onclick = runCompare;
  cancelBtn.onclick = () => {
    seq++;
    pendingFallback = null;
    resetWorker();
    setBusy(false);
    report(panel, '已取消对比');
  };
  swapBtn.onclick = () => {
    const lf = sides.left.getLargeFile();
    const rf = sides.right.getLargeFile();
    const lt = sides.left.getText();
    const rt = sides.right.getText();
    const ln = sides.left.getName();
    const rn = sides.right.getName();

    if (rf) sides.left.setLargeFile(rf); else sides.left.setText(rt, rn);
    if (lf) sides.right.setLargeFile(lf); else sides.right.setText(lt, ln);
    if (lastResult) runCompare();
  };
  clearAllBtn.onclick = () => {
    sides.left.setText('', '');
    sides.right.setText('', '');
    lastResult = null;
    resultPanel.hidden = true;
    report(panel, '');
  };
  collapseInputsBtn.onclick = () => {
    const collapsed = !inputsGrid.hidden;
    inputsGrid.hidden = collapsed;
    collapseInputsBtn.textContent = collapsed ? '展开输入区' : '收起输入区';
    collapseInputsBtn.setAttribute('aria-expanded', String(!collapsed));
  };

  highlightToggle.onchange = updateHighlightClass;
  onlyDiffToggle.onchange = () => {
    if (!lastResult) return;
    displayEntries = buildDisplayEntries(lastResult.rows);
    currentPage = 1;
    renderTablePage();
  };
  for (const opt of [ignoreEolToggle, ignoreWsToggle, ignoreCaseToggle]) {
    opt.onchange = () => { if (lastResult) runCompare(); };
  }
  for (const btn of panel.querySelectorAll('[data-diff-layout]')) {
    btn.onclick = () => {
      layoutMode = btn.dataset.diffLayout;
      for (const b of panel.querySelectorAll('[data-diff-layout]')) {
        b.setAttribute('aria-pressed', String(b.dataset.diffLayout === layoutMode));
      }
      if (lastResult) renderTablePage();
    };
  }

  hunkPrevBtn.onclick = () => jumpToHunk(activeHunk - 1);
  hunkNextBtn.onclick = () => jumpToHunk(activeHunk + 1);

  pagerPrev.onclick = () => { currentPage--; renderTablePage(); };
  pagerNext.onclick = () => { currentPage++; renderTablePage(); };
  find('.diff-pager-form').onsubmit = event => {
    event.preventDefault();
    currentPage = pagerInput.valueAsNumber || 1;
    renderTablePage();
  };

  copyDiffBtn.onclick = () => copyText(panel, buildUnifiedReport());

  diffRenderedWrap.addEventListener('click', async event => {
    const copyBtn = event.target.closest('.md-code-copy');
    if (copyBtn) {
      const codeEl = copyBtn.closest('.md-code-block, .md-mermaid-block')?.querySelector('pre code');
      if (codeEl) await copyText(panel, codeEl.textContent || '');
      return;
    }
    const toggleBtn = event.target.closest('.md-mermaid-toggle');
    if (toggleBtn) {
      const rawPre = toggleBtn.closest('.md-mermaid-block')?.querySelector('.md-mermaid-raw');
      if (!rawPre) return;
      const show = rawPre.hidden;
      rawPre.hidden = !show;
      toggleBtn.setAttribute('aria-pressed', String(show));
      toggleBtn.textContent = show ? '隐藏源码' : '查看源码';
      return;
    }
    const anchor = event.target.closest('a[href^="#"]');
    if (anchor) event.preventDefault();
  });

  function setFullscreen(active) {
    if (!fullscreenBtn) return;
    panel.classList.toggle('is-fullscreen', active);
    document.body.classList.toggle('tool-is-fullscreen', active);
    fullscreenBtn.setAttribute('aria-pressed', String(active));
    fullscreenBtn.textContent = active ? '退出全屏' : '全屏';
  }

  if (fullscreenBtn) {
    fullscreenBtn.onclick = () => setFullscreen(!panel.classList.contains('is-fullscreen'));
    document.addEventListener('keydown', event => {
      if (
        event.key === 'Escape' &&
        panel.classList.contains('is-fullscreen') &&
        !sides.left.searchCtrl.isOpen() &&
        !sides.right.searchCtrl.isOpen()
      ) {
        event.preventDefault();
        setFullscreen(false);
      }
    });
  }

  syncFormatControls();

  return {
    exitFullscreen: () => setFullscreen(false),
    loadFromTool({ format, content, filename = '' }) {
      formatSelect.value = format || 'text';
      syncFormatControls();
      inputsGrid.hidden = false;
      collapseInputsBtn.textContent = '收起输入区';
      collapseInputsBtn.setAttribute('aria-expanded', 'true');
      if (!sides.left.hasContent()) {
        sides.left.setText(content, filename);
        report(panel, '已填入基准内容 A，请在右侧粘贴或拖入对比内容 B。');
        sides.right.area.focus();
      } else if (!sides.right.hasContent()) {
        sides.right.setText(content, filename);
        runCompare();
      } else {
        sides.left.setText(content, filename);
        report(panel, '已更新基准内容 A，点击“开始对比”查看最新差异。');
      }
    }
  };
}
