import { initDiffPanel } from './diff-ui.js?v=6';
import { openLarge } from './large.js?v=6';
import { initMarkdownPanel } from './markdown-ui.js?v=6';
import { countTextStats } from './search-core.js?v=4';
import { attachEditorSearch } from './search-ui.js?v=4';

// 原 github.io 入口可能跳到自定义域名的 HTTP 地址。复制功能需要安全上下文。
if (location.origin === 'http://tools.hexiangup.com') location.replace(location.href.replace(/^http:/, 'https:'));

const text = document.querySelector('#text');
const json = document.querySelector('#json');
const markdown = document.querySelector('#markdown');
const diff = document.querySelector('#diff');
const password = document.querySelector('#password');
const panels = [text, json, markdown, diff, password];
const format = json.querySelector('select');
let markdownController = null;
let diffController = null;

function showTool() {
  const active = panels.find(panel => '#' + panel.id === location.hash) || text;
  if (active !== markdown && markdownController) markdownController.exitFullscreen();
  if (active !== diff && diffController) diffController.exitFullscreen();
  if (active === markdown && markdownController) markdownController.onActivate();
  for (const panel of panels) panel.hidden = panel !== active;
  for (const link of document.querySelectorAll('nav a')) {
    link.setAttribute('aria-current', link.hash === '#' + active.id ? 'page' : 'false');
  }
  if (active === password && !result.value) generate();
  document.title = document.querySelector('[aria-current="page"]').textContent.trim() + ' · 内容处理';
}

function report(panel, message, error = false) {
  const status = panel.querySelector('[role="status"]');
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('error', error);
}

async function copy(panel, content) {
  if (!navigator.clipboard) return report(panel, '当前浏览器不支持自动复制，请手动复制。', true);
  try {
    await navigator.clipboard.writeText(content);
    report(panel, '已复制');
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    report(panel, '浏览器未允许写入剪贴板，请手动复制。', true);
  }
}

diffController = initDiffPanel({ panel: diff, copyText: copy, report });

function sendToDiff(payload) {
  location.hash = '#diff';
  showTool();
  diffController.loadFromTool(payload);
}

markdownController = initMarkdownPanel({ panel: markdown, copyText: copy, report, sendToDiff });

const textActions = {
  unique: value => [...new Set(value.split('\n'))].join('\n'),
  blanks: value => value.split('\n').filter(line => line.trim()).join('\n'),
  trim: value => value.split('\n').map(line => line.trim()).join('\n'),
  sort: value => {
    const lines = value.replace(/\n$/, '').split('\n');
    lines.sort(new Intl.Collator('zh-CN', { numeric: true }).compare);
    return lines.join('\n') + (value.endsWith('\n') ? '\n' : '');
  },
  upper: value => value.toUpperCase(),
  lower: value => value.toLowerCase()
};

// JSON.parse 只负责校验。直接调整原文的空白，保留长整数、键顺序和字符串转义。
function compact(source) {
  return source.replace(/"(?:[^"\\]|\\.)*"|\s+/g, part => part[0] === '"' ? part : '');
}

function layout(source, lines = false) {
  let depth = 0;
  return source.replace(/"(?:[^"\\]|\\.)*"|\[\]|\{\}|[[\]{},:]/g, token => {
    if (token.length > 1) return token;
    if (token === '[' || token === '{') depth++;
    if (token === ']' || token === '}') depth--;
    if (lines) return token === ',' && depth === 0 ? '\n' : token;
    if (token === ':') return ': ';
    const newline = '\n' + '  '.repeat(depth);
    return token === ']' || token === '}' ? newline + token : token + newline;
  });
}

function processJson(panel, source, op, update) {
  if (!source.trim()) return report(panel, '请先输入内容。', true);
  const isLines = format.value === 'jsonl';
  const records = isLines ? source.replace(/\n$/, '').split('\n') : [source];
  for (const [index, row] of records.entries()) {
    try {
      JSON.parse(row);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      const prefix = isLines ? '第 ' + (index + 1) + ' 行 · ' : '';
      const reason = row.trim() ? error.message : 'JSONL 不允许空行';
      return report(panel, prefix + reason, true);
    }
  }
  if (op === 'check') {
    report(panel, isLines ? '校验通过，共 ' + records.length + ' 条记录' : 'JSON 校验通过');
    return;
  }
  if (op === 'compact') return update(records.map(compact).join('\n'));
  if (isLines) return update(layout('[' + records.map(compact).join(',') + ']'), 'json');
  const data = compact(source);
  if (op === 'pretty') return update(layout(data));
  if (!data.startsWith('[')) return report(panel, '转 JSONL 需要最外层为数组。', true);
  if (data === '[]') return report(panel, '空数组没有可转换的记录。', true);
  update(layout(data.slice(1, -1), true), 'jsonl');
}

for (const panel of [text, json]) {
  const isJson = panel === json;
  const editor = document.querySelector('#editor').content.cloneNode(true);
  panel.prepend(editor.querySelector('.toolbar'));
  panel.append(editor);
  const find = selector => panel.querySelector(selector);
  const area = find('textarea');
  const pad = find('.pad');
  const fileInput = find('input[type=file]');
  const undo = find('.undo');
  const filename = find('.filename');
  const statsEl = find('.stats');
  const extension = () => isJson ? format.value : 'txt';
  let previous;
  let statsTimer;
  fileInput.accept = isJson ? '.json,.jsonl' : '.txt';
  area.setAttribute('aria-label', isJson ? 'JSON 或 JSONL 内容' : '文本内容');
  find('.hint strong').textContent = isJson ? '拖入 JSON 或 JSONL 文件' : '拖入 TXT 文件';

  const searchCtrl = attachEditorSearch({
    container: panel,
    textarea: area,
    mountBefore: pad,
    toggleButton: find('.search-btn'),
    replaceToggleButton: !isJson ? find('#toggle') : null,
    allowReplace: !isJson,
    onReplace: nextValue => update(nextValue),
    onStatus: (msg, err) => report(panel, msg, err)
  });

  function updateStatsNow() {
    const { lines, chars, bytes } = countTextStats(area.value);
    statsEl.textContent = lines.toLocaleString() + ' 行 · ' + chars.toLocaleString() + ' 字符 · ' + bytes.toLocaleString() + ' 字节';
  }

  function scheduleStats() {
    clearTimeout(statsTimer);
    if (area.value.length < 150000) updateStatsNow();
    else statsTimer = setTimeout(updateStatsNow, 180);
  }

  function refresh() {
    const value = area.value;
    scheduleStats();
    for (const button of panel.querySelectorAll('.copy, .download, .clear')) button.disabled = !value;
    undo.disabled = !previous;
    if (isJson) {
      const isLines = extension() === 'jsonl';
      find('[data-op="pretty"]').hidden = isLines;
      find('[data-op="convert"]').textContent = isLines ? '转数组' : '转 JSONL';
    }
    report(panel, '');
  }

  function update(value, type = extension(), name = filename.textContent) {
    previous = { value: area.value, type: extension(), name: filename.textContent };
    area.value = value;
    if (isJson) format.value = type;
    filename.textContent = name;
    searchCtrl.notifyContentChanged();
    refresh();
  }

  area.oninput = () => {
    previous = null;
    searchCtrl.notifyContentChanged();
    refresh();
  };
  if (isJson) format.onchange = refresh;
  undo.onclick = () => {
    area.value = previous.value;
    filename.textContent = previous.name;
    if (isJson) format.value = previous.type;
    previous = null;
    searchCtrl.notifyContentChanged();
    refresh();
  };
  find('.clear').onclick = () => update('', extension(), '');
  find('.copy').onclick = () => copy(panel, area.value);
  find('.to-diff').onclick = () => sendToDiff({
    format: isJson ? extension() : 'text',
    content: area.value,
    filename: filename.textContent
  });
  find('.download').onclick = () => {
    const link = document.createElement('a');
    const stem = filename.textContent.replace(/\.[^.]+$/, '');
    link.download = (stem ? stem + '-处理后' : 'result') + '.' + extension();
    link.href = URL.createObjectURL(new Blob([area.value], { type: 'text/plain;charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  for (const button of panel.querySelectorAll('[data-op]')) {
    button.onclick = () => {
      const op = button.dataset.op;
      if (isJson) return processJson(panel, area.value, op, update);
      if (!area.value) return report(panel, '请先输入内容。', true);
      const next = textActions[op](area.value);
      if (next === area.value) return report(panel, '内容没有变化');
      update(next);
    };
  }

  const reader = new FileReader();
  reader.onerror = () => report(panel, '无法读取文件 · ' + reader.error.message, true);
  function openFiles(files) {
    reader.abort();
    if (files.length !== 1) return report(panel, '请一次选择一个文件。', true);
    const file = files[0];
    const dot = file.name.lastIndexOf('.');
    const suffix = dot >= 0 ? file.name.slice(dot).toLowerCase() : '';
    if (!fileInput.accept.split(',').includes(suffix)) {
      return report(panel, '仅支持 ' + fileInput.accept.replace(',', ' 和 ') + ' 文件。', true);
    }
    if (!file.size) return report(panel, '文件为空，已保留原内容。', true);
    if (file.size > 20 * 1024 * 1024 || find('.force-large').checked) {
      report(panel, '');
      openLarge(panel, file, isJson ? 'json' : 'text');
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
      if (!source) return report(panel, '文件为空，已保留原内容。', true);
      update(source, suffix.slice(1), file.name);
      if (isJson) processJson(panel, area.value, 'check', update);
    };
    reader.readAsArrayBuffer(file);
  }
  find('.open').onclick = () => fileInput.click();
  fileInput.onchange = () => {
    openFiles(fileInput.files);
    fileInput.value = '';
  };
  panel.ondragover = event => {
    if (panel.classList.contains('streaming')) return;
    if (event.dataTransfer.types.includes('Files')) panel.classList.add('dragging');
  };
  panel.ondragleave = event => {
    if (!panel.contains(event.relatedTarget)) panel.classList.remove('dragging');
  };
  panel.ondrop = event => {
    if (panel.classList.contains('streaming')) return;
    panel.classList.remove('dragging');
    if (event.dataTransfer.files.length) openFiles(event.dataTransfer.files);
  };
  refresh();
}

// 文件拖到编辑区外时，不让浏览器打开文件并丢失当前内容。
for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, event => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  });
}

const result = password.querySelector('output');
const size = password.querySelector('input[type=range]');
const copyPassword = password.querySelector('.copy');
function generate() {
  password.querySelector('strong').textContent = size.value;
  const exclude = password.querySelector('#exclude').checked;
  const groups = [...password.querySelectorAll('fieldset input:checked')]
    .map(box => exclude ? box.value.replace(/[0Oo1Il]/g, '') : box.value);
  copyPassword.disabled = !groups.length;
  result.value = '';
  if (!groups.length) return report(password, '请选择至少一种字符。', true);
  const alphabet = groups.join('');
  const length = size.valueAsNumber;
  // 只接受完整的等长区间，避免取余偏差。每个已选字符组至少出现一次。
  const limit = 256 - 256 % alphabet.length;
  let value;
  do {
    value = '';
    while (value.length < length) {
      for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
        if (byte < limit) value += alphabet[byte % alphabet.length];
        if (value.length === length) break;
      }
    }
  } while (!groups.every(group => [...value].some(char => group.includes(char))));
  result.value = value;
  report(password, '');
}

password.oninput = generate;
password.querySelector('.refresh').onclick = generate;
copyPassword.onclick = () => copy(password, result.value);
window.addEventListener('hashchange', showTool);
showTool();
