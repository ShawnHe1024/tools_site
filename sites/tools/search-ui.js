// 通用编辑器搜索栏组件：支持大文件后台搜索、防抖、防卡顿定位、分页匹配列表与可选替换。
import {
  MAX_INDEXED_MATCHES,
  WORKER_THRESHOLD,
  buildLineIndex,
  findNextMatchOffset,
  getLineSnippet,
  offsetToLineCol,
  replaceAllInText,
  replaceSingleMatch,
  searchInText
} from './search-core.js?v=4';

const LIST_PAGE_SIZE = 50;

function createSvg(pathD) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathD);
  svg.append(path);
  return svg;
}

function renderSnippet(container, snippet) {
  container.replaceChildren();
  if (snippet.clippedBefore) {
    const dots = document.createElement('span');
    dots.className = 'snippet-ellipsis';
    dots.textContent = '…';
    container.append(dots);
  }
  if (snippet.before) container.append(snippet.before);
  const mark = document.createElement('mark');
  mark.textContent = snippet.match;
  container.append(mark);
  if (snippet.after) container.append(snippet.after);
  if (snippet.clippedAfter || snippet.multiline) {
    const dots = document.createElement('span');
    dots.className = 'snippet-ellipsis';
    dots.textContent = '…';
    container.append(dots);
  }
}

/**
 * 为任意包含 textarea 的编辑容器挂载对大文件友好的搜索/替换功能。
 */
export function attachEditorSearch({
  container,
  textarea,
  mountBefore,
  toggleButton = null,
  replaceToggleButton = null,
  allowReplace = false,
  onReplace = null,
  onStatus = null
}) {
  const bar = document.createElement('div');
  bar.className = 'search-bar';
  bar.hidden = true;
  bar.setAttribute('role', 'search');
  bar.setAttribute('aria-label', '在编辑器中搜索');

  // 主搜索行
  const row = document.createElement('div');
  row.className = 'search-row';

  const inputWrap = document.createElement('div');
  inputWrap.className = 'search-input-wrap';
  const queryInput = document.createElement('input');
  queryInput.type = 'search';
  queryInput.className = 'search-query';
  queryInput.placeholder = '搜索内容（回车下一个，Shift+回车上一个）';
  queryInput.setAttribute('aria-label', '搜索内容');
  queryInput.autocomplete = 'off';
  queryInput.spellcheck = false;
  inputWrap.append(queryInput);

  const flags = document.createElement('div');
  flags.className = 'search-flags';

  const mkFlag = (label, title) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-flag';
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-pressed', 'false');
    return btn;
  };
  const caseBtn = mkFlag('Aa', '区分大小写');
  const wordBtn = mkFlag('全词', '全词匹配');
  const regexBtn = mkFlag('.*', '正则表达式');
  flags.append(caseBtn, wordBtn, regexBtn);

  const countEl = document.createElement('span');
  countEl.className = 'search-count';
  countEl.setAttribute('aria-live', 'polite');

  const nav = document.createElement('div');
  nav.className = 'search-nav';
  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'search-step';
  prevBtn.title = '上一个匹配 (Shift+Enter)';
  prevBtn.setAttribute('aria-label', '上一个匹配');
  prevBtn.append(createSvg('m18 15-6-6-6 6'));
  prevBtn.disabled = true;

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'search-step';
  nextBtn.title = '下一个匹配 (Enter)';
  nextBtn.setAttribute('aria-label', '下一个匹配');
  nextBtn.append(createSvg('m6 9 6 6 6-6'));
  nextBtn.disabled = true;

  const listBtn = document.createElement('button');
  listBtn.type = 'button';
  listBtn.className = 'search-list-toggle';
  listBtn.textContent = '列表';
  listBtn.title = '展开分页匹配列表（大文件友好）';
  listBtn.setAttribute('aria-expanded', 'false');
  listBtn.disabled = true;

  let replaceModeBtn = null;
  if (allowReplace) {
    replaceModeBtn = document.createElement('button');
    replaceModeBtn.type = 'button';
    replaceModeBtn.className = 'search-replace-toggle';
    replaceModeBtn.textContent = '替换';
    replaceModeBtn.setAttribute('aria-expanded', 'false');
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'search-close';
  closeBtn.title = '关闭搜索 (Esc)';
  closeBtn.setAttribute('aria-label', '关闭搜索');
  closeBtn.append(createSvg('M6 6l12 12M18 6 6 18'));

  nav.append(prevBtn, nextBtn, listBtn);
  if (replaceModeBtn) nav.append(replaceModeBtn);
  nav.append(closeBtn);

  row.append(inputWrap, flags, countEl, nav);
  bar.append(row);

  // 可选替换行
  let replaceRow = null;
  let replaceInput = null;
  let replaceOneBtn = null;
  let replaceAllBtn = null;
  if (allowReplace) {
    replaceRow = document.createElement('div');
    replaceRow.className = 'search-replace-row';
    replaceRow.hidden = true;

    replaceInput = document.createElement('input');
    replaceInput.type = 'text';
    replaceInput.className = 'search-replacement';
    replaceInput.placeholder = '替换为（留空即删除）';
    replaceInput.setAttribute('aria-label', '替换为');
    replaceInput.autocomplete = 'off';
    replaceInput.spellcheck = false;

    replaceOneBtn = document.createElement('button');
    replaceOneBtn.type = 'button';
    replaceOneBtn.textContent = '替换当前';
    replaceOneBtn.disabled = true;

    replaceAllBtn = document.createElement('button');
    replaceAllBtn.type = 'button';
    replaceAllBtn.textContent = '全部替换';
    replaceAllBtn.disabled = true;

    replaceRow.append(replaceInput, replaceOneBtn, replaceAllBtn);
    bar.append(replaceRow);
  }

  // 当前匹配预览条（不遮挡大文本，随时可点击定位）
  const currentBar = document.createElement('div');
  currentBar.className = 'search-current';
  currentBar.hidden = true;
  const currentLoc = document.createElement('span');
  currentLoc.className = 'search-loc';
  const currentSnippet = document.createElement('code');
  currentSnippet.className = 'search-snippet';
  const focusBtn = document.createElement('button');
  focusBtn.type = 'button';
  focusBtn.className = 'search-jump-btn';
  focusBtn.textContent = '定位光标';
  currentBar.append(currentLoc, currentSnippet, focusBtn);
  bar.append(currentBar);

  // 分页匹配列表面板
  const listPanel = document.createElement('div');
  listPanel.className = 'search-results';
  listPanel.hidden = true;
  const listItems = document.createElement('div');
  listItems.className = 'search-results-items';
  const listPager = document.createElement('div');
  listPager.className = 'search-results-pager';
  const listPrev = document.createElement('button');
  listPrev.type = 'button';
  listPrev.textContent = '上一页';
  const listInfo = document.createElement('span');
  const listNext = document.createElement('button');
  listNext.type = 'button';
  listNext.textContent = '下一页';
  listPager.append(listPrev, listInfo, listNext);
  listPanel.append(listItems, listPager);
  bar.append(listPanel);

  if (mountBefore) mountBefore.before(bar);
  else container.prepend(bar);

  let docVersion = 0;
  let workerVersion = -1;
  let worker = null;
  let workerTimer = null;
  let debounceTimer = null;
  let searchSeq = 0;
  let lineStarts = null;
  let lineStartsVersion = -1;

  let starts = new Uint32Array(0);
  let ends = new Uint32Array(0);
  let matchCount = 0;
  let truncated = false;
  let activeIndex = -1;
  let listOpen = false;
  let listPage = 1;
  let lastError = '';
  let searching = false;

  const getOptions = () => ({
    caseSensitive: caseBtn.getAttribute('aria-pressed') === 'true',
    wholeWord: wordBtn.getAttribute('aria-pressed') === 'true',
    regex: regexBtn.getAttribute('aria-pressed') === 'true'
  });

  function ensureLocalLineIndex() {
    if (lineStartsVersion !== docVersion || !lineStarts) {
      lineStarts = buildLineIndex(textarea.value);
      lineStartsVersion = docVersion;
    }
    return lineStarts;
  }

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker(new URL('./search-worker.js?v=4', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.type === 'searchResult') {
        if (data.id !== searchSeq || data.version !== docVersion) return;
        clearTimeout(workerTimer);
        searching = false;
        starts = data.starts;
        ends = data.ends;
        matchCount = data.count;
        truncated = data.truncated;
        lastError = data.error || '';
        if (data.lineStarts && data.lineStarts.length) {
          lineStarts = data.lineStarts;
          lineStartsVersion = docVersion;
        }
        applySearchResult();
      } else if (data.type === 'error') {
        if (data.id !== searchSeq) return;
        clearTimeout(workerTimer);
        searching = false;
        lastError = data.message || '搜索失败';
        applySearchResult();
      }
    };
    worker.onerror = () => {
      clearTimeout(workerTimer);
      searching = false;
      resetWorker();
      runSearchNow(true);
    };
    return worker;
  }

  function resetWorker() {
    if (worker) {
      worker.terminate();
      worker = null;
      workerVersion = -1;
    }
  }

  function updateToggleStates() {
    const open = !bar.hidden;
    if (toggleButton) toggleButton.setAttribute('aria-expanded', String(open));
    if (replaceToggleButton) {
      replaceToggleButton.setAttribute('aria-expanded', String(open && replaceRow && !replaceRow.hidden));
    }
    if (replaceModeBtn && replaceRow) {
      replaceModeBtn.setAttribute('aria-expanded', String(!replaceRow.hidden));
    }
  }

  function updateCountUI() {
    countEl.classList.toggle('error', Boolean(lastError));
    if (searching) {
      countEl.textContent = '搜索中…';
      prevBtn.disabled = nextBtn.disabled = listBtn.disabled = true;
      if (replaceOneBtn) replaceOneBtn.disabled = true;
      if (replaceAllBtn) replaceAllBtn.disabled = true;
      return;
    }
    if (lastError) {
      countEl.textContent = lastError;
      prevBtn.disabled = nextBtn.disabled = listBtn.disabled = true;
      if (replaceOneBtn) replaceOneBtn.disabled = true;
      if (replaceAllBtn) replaceAllBtn.disabled = true;
      return;
    }
    if (!queryInput.value) {
      countEl.textContent = '';
      prevBtn.disabled = nextBtn.disabled = listBtn.disabled = true;
      if (replaceOneBtn) replaceOneBtn.disabled = true;
      if (replaceAllBtn) replaceAllBtn.disabled = true;
      return;
    }
    const suffix = truncated ? '+' : '';
    if (matchCount === 0) {
      countEl.textContent = '0 处匹配';
    } else {
      const pos = activeIndex >= 0 ? (activeIndex + 1).toLocaleString() : '0';
      countEl.textContent = pos + ' / ' + matchCount.toLocaleString() + suffix;
    }
    const hasMatch = matchCount > 0;
    prevBtn.disabled = nextBtn.disabled = listBtn.disabled = !hasMatch;
    if (replaceOneBtn) replaceOneBtn.disabled = !hasMatch || activeIndex < 0;
    if (replaceAllBtn) replaceAllBtn.disabled = !hasMatch;
  }

  function scrollTextareaToOffset(offset) {
    const text = textarea.value;
    const idx = ensureLocalLineIndex();
    const loc = offsetToLineCol(idx, text.length, offset);
    const style = getComputedStyle(textarea);
    const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) * 1.7) || 24;
    const paddingTop = parseFloat(style.paddingTop) || 0;
    const totalLines = Math.max(1, idx.length);

    // 针对大文件直接按行高估算或按比例滚动，O(1) 且不复制文本
    let targetTop;
    if (textarea.scrollHeight > textarea.clientHeight) {
      const approxMaxHeight = totalLines * lineHeight;
      if (Math.abs(textarea.scrollHeight - approxMaxHeight) > approxMaxHeight * 0.25) {
        // 存在大量自动换行时按字符偏移比例定位更准确
        const ratio = text.length ? offset / text.length : 0;
        targetTop = ratio * textarea.scrollHeight - textarea.clientHeight * 0.35;
      } else {
        targetTop = paddingTop + loc.lineIndex * lineHeight - textarea.clientHeight * 0.35;
      }
      textarea.scrollTop = Math.max(0, targetTop);
    }
    return loc;
  }

  function selectMatch(index, focusArea = false) {
    if (index < 0 || index >= matchCount) {
      activeIndex = -1;
      currentBar.hidden = true;
      updateCountUI();
      return;
    }
    activeIndex = index;
    const start = starts[index];
    const end = ends[index];
    const loc = scrollTextareaToOffset(start);

    // 尽量在 textarea 中保持选区同步，大文本下仅操作选区不破坏撤销栈
    try {
      if (focusArea) textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(start, end);
      if (focusArea) scrollTextareaToOffset(start);
    } catch {
      // 某些隐藏状态下的浏览器安全忽略
    }

    const snippet = getLineSnippet(textarea.value, ensureLocalLineIndex(), start, end);
    currentLoc.textContent = '第 ' + loc.line.toLocaleString() + ' 行 · 列 ' + loc.col;
    renderSnippet(currentSnippet, snippet);
    currentBar.hidden = false;
    updateCountUI();

    if (listOpen) {
      const targetPage = Math.floor(index / LIST_PAGE_SIZE) + 1;
      if (targetPage !== listPage) {
        listPage = targetPage;
        renderListPage();
      } else {
        for (const el of listItems.children) {
          el.classList.toggle('active', Number(el.dataset.index) === activeIndex);
        }
      }
    }
  }

  function renderListPage() {
    if (!listOpen || !matchCount) {
      listPanel.hidden = true;
      return;
    }
    listPanel.hidden = false;
    const totalPages = Math.max(1, Math.ceil(matchCount / LIST_PAGE_SIZE));
    listPage = Math.min(totalPages, Math.max(1, listPage));
    const from = (listPage - 1) * LIST_PAGE_SIZE;
    const to = Math.min(matchCount, from + LIST_PAGE_SIZE);
    const idx = ensureLocalLineIndex();
    const text = textarea.value;

    const frag = document.createDocumentFragment();
    for (let i = from; i < to; i++) {
      const snippet = getLineSnippet(text, idx, starts[i], ends[i], 44);
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'search-result-item' + (i === activeIndex ? ' active' : '');
      item.dataset.index = String(i);

      const badge = document.createElement('span');
      badge.className = 'search-result-line';
      badge.textContent = snippet.line.toLocaleString() + ':' + snippet.col;

      const code = document.createElement('code');
      code.className = 'search-result-text';
      renderSnippet(code, snippet);

      item.append(badge, code);
      item.onclick = () => selectMatch(i, true);
      frag.append(item);
    }
    listItems.replaceChildren(frag);
    const capHint = truncated ? '（仅索引前 ' + MAX_INDEXED_MATCHES.toLocaleString() + ' 处）' : '';
    listInfo.textContent = '第 ' + listPage + ' / ' + totalPages + ' 页' + capHint;
    listPrev.disabled = listPage <= 1;
    listNext.disabled = listPage >= totalPages;
  }

  function applySearchResult() {
    if (lastError || !matchCount) {
      activeIndex = -1;
      currentBar.hidden = true;
      listPanel.hidden = true;
      updateCountUI();
      return;
    }
    // 优先定位到当前光标之后最近的匹配
    const cursor = textarea.selectionStart || 0;
    let lo = 0;
    let hi = matchCount - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] >= cursor) {
        best = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    listPage = Math.floor(best / LIST_PAGE_SIZE) + 1;
    selectMatch(best, false);
    if (listOpen) renderListPage();
  }

  function runSearchNow(forceSync = false) {
    clearTimeout(debounceTimer);
    clearTimeout(workerTimer);
    const query = queryInput.value;
    const seq = ++searchSeq;
    lastError = '';

    if (!query) {
      searching = false;
      starts = new Uint32Array(0);
      ends = new Uint32Array(0);
      matchCount = 0;
      truncated = false;
      activeIndex = -1;
      currentBar.hidden = true;
      listPanel.hidden = true;
      updateCountUI();
      return;
    }

    const text = textarea.value;
    const options = getOptions();

    if (!forceSync && text.length >= WORKER_THRESHOLD && typeof Worker !== 'undefined') {
      searching = true;
      updateCountUI();
      const w = ensureWorker();
      const payload = {
        type: 'search',
        id: seq,
        version: docVersion,
        query,
        options,
        maxMatches: MAX_INDEXED_MATCHES
      };
      if (workerVersion !== docVersion) {
        payload.text = text;
        workerVersion = docVersion;
      }
      w.postMessage(payload);
      // 防止复杂正则导致后台长时间回溯
      workerTimer = setTimeout(() => {
        if (seq !== searchSeq || !searching) return;
        resetWorker();
        searching = false;
        lastError = '搜索超时，请简化正则表达式或缩短关键词';
        starts = new Uint32Array(0);
        ends = new Uint32Array(0);
        matchCount = 0;
        applySearchResult();
      }, 4000);
      return;
    }

    searching = false;
    const result = searchInText(text, query, options, MAX_INDEXED_MATCHES);
    starts = result.starts;
    ends = result.ends;
    matchCount = result.count;
    truncated = result.truncated;
    lastError = result.error;
    applySearchResult();
  }

  function scheduleSearch() {
    clearTimeout(debounceTimer);
    const len = textarea.value.length;
    const delay = len < 80000 ? 30 : len < 1000000 ? 150 : 280;
    debounceTimer = setTimeout(() => runSearchNow(), delay);
  }

  function step(delta) {
    if (searching) return;
    if (!matchCount) {
      if (queryInput.value) runSearchNow();
      return;
    }
    // 若超出索引上限且用户继续向后翻，直接按需流式查找下一处
    if (truncated && delta > 0 && activeIndex === matchCount - 1) {
      const next = findNextMatchOffset(textarea.value, queryInput.value, getOptions(), ends[activeIndex], false);
      if (next) {
        const loc = scrollTextareaToOffset(next.start);
        textarea.setSelectionRange(next.start, next.end);
        const snippet = getLineSnippet(textarea.value, ensureLocalLineIndex(), next.start, next.end);
        currentLoc.textContent = '第 ' + loc.line.toLocaleString() + ' 行 · 列 ' + loc.col + '（超出索引范围）';
        renderSnippet(currentSnippet, snippet);
        currentBar.hidden = false;
        return;
      }
    }
    const nextIdx = (activeIndex + delta + matchCount) % matchCount;
    selectMatch(nextIdx, false);
  }

  function open(withReplace = false) {
    bar.hidden = false;
    if (allowReplace && replaceRow) {
      replaceRow.hidden = !withReplace;
    }
    // 若当前选区较短且无换行，自动填入搜索框
    const selStart = textarea.selectionStart;
    const selEnd = textarea.selectionEnd;
    if (!queryInput.value && selEnd > selStart && selEnd - selStart <= 120) {
      const selected = textarea.value.slice(selStart, selEnd);
      if (!selected.includes('\n')) queryInput.value = selected;
    }
    updateToggleStates();
    queryInput.focus();
    queryInput.select();
    if (queryInput.value) runSearchNow();
  }

  function close() {
    clearTimeout(debounceTimer);
    clearTimeout(workerTimer);
    bar.hidden = true;
    listOpen = false;
    listPanel.hidden = true;
    listBtn.setAttribute('aria-expanded', 'false');
    updateToggleStates();
    textarea.focus({ preventScroll: true });
  }

  function notifyContentChanged() {
    docVersion++;
    lineStarts = null;
    lineStartsVersion = -1;
    if (!bar.hidden && queryInput.value) {
      scheduleSearch();
    } else {
      starts = new Uint32Array(0);
      ends = new Uint32Array(0);
      matchCount = 0;
      activeIndex = -1;
      currentBar.hidden = true;
      listPanel.hidden = true;
      updateCountUI();
    }
  }

  // 事件绑定
  queryInput.oninput = scheduleSearch;
  queryInput.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (debounceTimer) runSearchNow();
      else step(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };

  for (const btn of [caseBtn, wordBtn, regexBtn]) {
    btn.onclick = () => {
      const next = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(next));
      runSearchNow();
    };
  }

  prevBtn.onclick = () => step(-1);
  nextBtn.onclick = () => step(1);
  focusBtn.onclick = () => {
    if (activeIndex >= 0 && activeIndex < matchCount) selectMatch(activeIndex, true);
  };
  closeBtn.onclick = close;

  listBtn.onclick = () => {
    listOpen = !listOpen;
    listBtn.setAttribute('aria-expanded', String(listOpen));
    if (listOpen) renderListPage();
    else listPanel.hidden = true;
  };
  listPrev.onclick = () => { listPage--; renderListPage(); };
  listNext.onclick = () => { listPage++; renderListPage(); };

  if (allowReplace && replaceRow) {
    replaceModeBtn.onclick = () => {
      replaceRow.hidden = !replaceRow.hidden;
      updateToggleStates();
      if (!replaceRow.hidden) replaceInput.focus();
    };
    replaceInput.onkeydown = event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        replaceOneBtn.click();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    replaceOneBtn.onclick = () => {
      if (activeIndex < 0 || activeIndex >= matchCount || !onReplace) return;
      const start = starts[activeIndex];
      const end = ends[activeIndex];
      const res = replaceSingleMatch(textarea.value, start, end, queryInput.value, replaceInput.value, getOptions());
      if (res.error) return onStatus?.(res.error, true);
      onReplace(res.text);
      textarea.setSelectionRange(res.end, res.end);
      onStatus?.('已替换 1 处');
      runSearchNow();
    };
    replaceAllBtn.onclick = () => {
      if (!queryInput.value || !onReplace) return;
      const res = replaceAllInText(textarea.value, queryInput.value, replaceInput.value, getOptions());
      if (res.error) return onStatus?.(res.error, true);
      if (res.count > 0) onReplace(res.text);
      onStatus?.('已替换 ' + res.count.toLocaleString() + ' 处');
      runSearchNow();
    };
  }

  if (toggleButton) {
    toggleButton.onclick = () => {
      if (bar.hidden) open(false);
      else close();
    };
  }
  if (replaceToggleButton && allowReplace) {
    replaceToggleButton.onclick = () => {
      if (bar.hidden) open(true);
      else if (replaceRow.hidden) {
        replaceRow.hidden = false;
        updateToggleStates();
        replaceInput.focus();
      } else {
        close();
      }
    };
  }

  container.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'f' && !event.altKey) {
      event.preventDefault();
      open(false);
    } else if (allowReplace && key === 'h') {
      event.preventDefault();
      open(true);
    }
  });

  return {
    open,
    close,
    notifyContentChanged,
    isOpen: () => !bar.hidden,
    destroy: () => {
      clearTimeout(debounceTimer);
      clearTimeout(workerTimer);
      resetWorker();
      bar.remove();
    }
  };
}
