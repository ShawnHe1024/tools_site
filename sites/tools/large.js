import { hydrateMermaid, renderMarkdown } from './markdown-core.js?v=4';
import { escapeRegex } from './search-core.js?v=4';

function appendHighlighted(container, rawText, query) {
  container.replaceChildren();
  if (!rawText) {
    container.textContent = '（空行）';
    return;
  }
  if (query.mode !== 'contains' || !query.term) {
    container.textContent = rawText;
    return;
  }
  let re;
  try {
    const source = query.regex ? query.term : escapeRegex(query.term);
    re = new RegExp(source, query.caseSensitive ? 'gu' : 'giu');
  } catch {
    container.textContent = rawText;
    return;
  }
  let last = 0;
  let hits = 0;
  let m;
  while ((m = re.exec(rawText)) !== null && hits < 80) {
    if (!m[0].length) {
      re.lastIndex = m.index + 1;
      if (m.index >= rawText.length) break;
      continue;
    }
    if (m.index > last) container.append(rawText.slice(last, m.index));
    const mark = document.createElement('mark');
    mark.textContent = m[0];
    container.append(mark);
    last = m.index + m[0].length;
    hits++;
  }
  if (last < rawText.length) container.append(rawText.slice(last));
}

export function openLarge(panel, file, kind = 'text') {
  const isJson = kind === 'json' || kind === true;
  const isMarkdown = kind === 'markdown';
  const view = document.querySelector('#large-file').content.firstElementChild.cloneNode(true);
  panel.classList.add('streaming');
  panel.append(view);
  const get = selector => view.querySelector(selector);
  const mode = get('.mode');
  const key = get('.key');
  const term = get('.term');
  const caseBox = get('.case-sensitive');
  const regexBox = get('.use-regex');
  const progress = get('progress');
  const notice = get('.notice');
  const page = get('.page');
  const fields = get('.fields');
  const split = get('.split');
  const previewBtn = get('.md-page-preview');
  const previewBox = get('.large-md-preview');
  const rowsBox = get('.rows');
  const arrayFile = isJson && file.name.toLowerCase().endsWith('.json');
  const worker = new Worker(new URL('./large-worker.js?v=4', import.meta.url));
  let current, stats, task, started, dirty;
  let lastEntries = [];
  let activeQuery = { mode: 'contains', key: '', term: '', caseSensitive: false, regex: false };
  const count = n => n.toLocaleString('en-US');

  const fileSize = file.size >= 2 ** 30 ? (file.size / 2 ** 30).toFixed(2) + ' GiB' : (file.size / 2 ** 20).toFixed(1) + ' MiB';
  get('.filename').textContent = file.name + ' · ' + fileSize + (arrayFile ? ' · 数组按项展示，导出 JSONL' : '');
  progress.max = file.size;

  if (!isJson) {
    mode.hidden = fields.hidden = true;
    get('.export summary').textContent = '导出或按行拆分';
  } else if (arrayFile) {
    mode.querySelector('[value="errors"]').remove();
    mode.querySelector('[value="valid"]').remove();
  }
  if (isMarkdown && previewBtn) {
    previewBtn.hidden = false;
  }

  mode.onchange = () => {
    key.hidden = mode.value !== 'field';
    key.required = !key.hidden;
    const hideTerm = ['valid', 'errors'].includes(mode.value);
    term.hidden = hideTerm;
    if (regexBox) regexBox.closest('label').hidden = mode.value !== 'contains';
    if (caseBox) caseBox.closest('label').hidden = hideTerm;
    term.placeholder = key.hidden ? '输入关键词（支持正则与忽略大小写）' : '完整字段值';
  };
  mode.onchange();

  get('.search').oninput = () => {
    dirty = true;
    get('.save').disabled = true;
    get('.pending').hidden = false;
  };

  function state(value, message = '', error = false) {
    view.dataset.state = value;
    notice.textContent = message;
    notice.classList.toggle('error', error);
    const busy = value === 'busy';
    for (const control of view.querySelectorAll('form input, form button, form select')) {
      control.disabled = busy;
    }
    get('.cancel').hidden = !busy;
    get('.leave').disabled = busy && task === 'save';
    get('.prev').disabled = busy || current <= 1;
    get('.next').disabled = busy || current >= Number(page.max);
    get('.save').disabled = busy || dirty;
    get('.pager').hidden = get('.export').hidden = !stats?.matches;
  }

  function renderMarkdownPage() {
    if (!previewBox || previewBox.hidden) return;
    const joined = lastEntries.map(e => e.raw).join('\n');
    const { html, hasMermaid } = renderMarkdown(joined);
    previewBox.innerHTML = html || '<p class="md-empty">当前页没有可预览的 Markdown 内容。</p>';
    if (hasMermaid) hydrateMermaid(previewBox);
  }

  function render(entries) {
    lastEntries = entries;
    rowsBox.replaceChildren();
    for (const item of entries) {
      const entry = document.createElement('details');
      entry.className = 'record';
      entry.dataset.line = item.line;
      const summary = document.createElement('summary');
      const label = document.createElement('b');
      label.textContent = count(item.line);
      const content = document.createElement('span');
      appendHighlighted(content, item.raw, activeQuery);
      summary.append(label, content);
      entry.append(summary);
      if (item.issue) {
        entry.classList.add('invalid');
        const reason = document.createElement('div');
        reason.textContent = item.issue;
        entry.append(reason);
      }
      rowsBox.append(entry);
    }
    rowsBox.scrollTop = 0;
    renderMarkdownPage();
  }

  function scan() {
    task = 'scan';
    dirty = false;
    get('.pending').hidden = true;
    stats = null;
    current = 1;
    progress.value = 0;
    started = performance.now();
    get('.summary').textContent = '正在打开文件…';
    activeQuery = {
      mode: mode.value,
      key: key.value.trim(),
      term: term.value,
      caseSensitive: Boolean(caseBox?.checked),
      regex: Boolean(regexBox?.checked)
    };
    render([]);
    state('busy');
    worker.postMessage({ type: task, file, isJson, query: activeQuery });
  }

  function turn(number) {
    task = 'page';
    state('busy', '正在读取第 ' + number + ' 页…');
    worker.postMessage({ type: task, number });
  }

  worker.onmessage = ({ data }) => {
    if (data.entries) render(data.entries);
    if (data.stats) {
      const s = data.stats;
      const done = data.type === 'done';
      progress.value = done ? file.size : data.bytes;
      const progressText = done ? '扫描完成' : '扫描中 ' + Math.floor(progress.position * 100) + '%';
      const elapsed = ((performance.now() - started) / 1000).toFixed(1);
      const unit = arrayFile ? ' 项' : ' 行';
      get('.summary').textContent = progressText + ' · ' + count(s.total) + unit + ' · 匹配 ' +
        count(s.matches) + unit + (isJson && !arrayFile ? ' · 错误 ' + count(s.errors) + ' 行' : '') + ' · ' + elapsed + ' 秒';
      if (done) {
        stats = s;
        page.value = 1;
        page.max = Math.ceil(s.matches / data.pageSize);
        get('.pages').textContent = '/ ' + count(Number(page.max)) + ' 页';
        state('ready', s.matches ? '' : '没有匹配行');
      }
    } else if (data.type === 'page') {
      current = data.number;
      page.value = current;
      state('ready');
    } else if (data.type === 'saving') {
      progress.value = data.bytes;
      notice.textContent = '已写入 ' + count(data.count) + ' 行';
    } else if (data.type === 'saved') {
      progress.value = file.size;
      state('ready', '已导出 ' + count(data.count) + ' 行，共 ' + count(data.parts) + ' 份 · ' + data.name);
    } else if (data.type === 'cancelled' || data.type === 'error') {
      const failed = data.type === 'error';
      const message = failed ? data.message : '已取消';
      if (task === 'scan') {
        get('.summary').textContent = '扫描未完成';
        render([]);
      }
      const partial = task === 'save' && split.value ? '。已完成的分片保留在所选目录中。' : '';
      state(stats ? 'ready' : failed ? 'error' : 'cancelled', message + partial, failed);
    }
  };
  worker.onerror = event => state('error', event.message || '无法启动后台处理，请刷新后重试。', true);

  if (previewBtn && previewBox) {
    previewBtn.onclick = () => {
      const show = previewBox.hidden;
      previewBox.hidden = !show;
      rowsBox.hidden = show;
      previewBtn.setAttribute('aria-pressed', String(show));
      previewBtn.textContent = show ? '返回行列表' : '预览当前页 Markdown';
      if (show) renderMarkdownPage();
    };
  }

  get('.leave').onclick = () => {
    worker.terminate();
    view.remove();
    panel.classList.remove('streaming');
  };
  get('.cancel').onclick = () => {
    worker.postMessage({ type: 'cancel' });
    notice.textContent = '正在取消…';
  };
  get('.search').onsubmit = event => {
    event.preventDefault();
    scan();
  };
  get('.reset').onclick = () => {
    get('.search').reset();
    mode.onchange();
    scan();
  };
  get('.prev').onclick = () => turn(current - 1);
  get('.next').onclick = () => turn(current + 1);
  get('.pager').onsubmit = event => {
    event.preventDefault();
    turn(page.valueAsNumber);
  };
  get('.export form').onsubmit = async event => {
    event.preventDefault();
    const keys = fields.value.split(',').map(s => s.trim()).filter(Boolean);
    if (keys.length && stats.invalid) return state('ready', '请先筛选有效行，再提取字段。', true);
    const parts = Number(split.value);
    if (!(parts ? window.showDirectoryPicker : window.showSaveFilePicker)) {
      return state('ready', '本浏览器不支持流式写入，请使用桌面版 Chrome 或 Edge。', true);
    }
    task = 'save';
    state('busy', '请选择保存位置…');
    get('.cancel').hidden = true;
    const ext = isJson ? 'jsonl' : isMarkdown ? 'md' : 'txt';
    const name = file.name.replace(/\.[^.]+$/, '') + '-筛选.' + ext;
    let handle;
    try {
      handle = parts ? await window.showDirectoryPicker({ mode: 'readwrite' })
        : await window.showSaveFilePicker({ suggestedName: name });
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      return state('ready', error.name === 'AbortError' ? '已取消保存' : error.message, error.name !== 'AbortError');
    }
    progress.value = 0;
    get('.cancel').hidden = false;
    notice.textContent = '正在导出…';
    worker.postMessage({ type: task, fields: keys, split: parts, handle, extension: ext });
  };
  scan();
}
