import { buildRequest, sendRequest } from './request.js';
import { parseCurl, toCurl } from './curl.js';
import { choices, prepareExport, readFiles, planImport } from './transfer.js';

const $ = id => document.getElementById(id);
const uid = () => crypto.randomUUID();
const active = () => state.requests.find(item => item.id === state.current);
const environment = () => state.environments.find(item => item.id === state.env);
const title = item => item.name.trim() || '未命名请求';
const newRequest = group => ({
  id: uid(), group, tab: 'params', name: '', method: 'GET', url: '', params: [], headers: [],
  type: 'none', payload: '', form: [], authType: 'none', token: '', user: '', password: ''
});
let db, state, controller, result, version;

function read(key, store = db.transaction('local').objectStore('local')) {
  return new Promise((resolve, reject) => {
    const get = store.get(key);
    get.onsuccess = () => resolve(get.result);
    get.onerror = () => reject(get.error);
  });
}

function storageError(message) {
  $('saved').classList.add('error');
  $('saved').textContent = message;
}

// Keep large responses out of the object written on each edit. Commit the new
// history index and its response atomically. Refuse stale writes from other tabs.
function save(record, remove = [], workspace = state) {
  $('requestNotice').textContent = '';
  if ($('saved').classList.contains('error')) return;
  const previous = version;
  const next = uid();
  version = next;
  const snapshot = structuredClone(workspace);
  $('saved').textContent = '保存中…';
  const tx = db.transaction('local', 'readwrite');
  const store = tx.objectStore('local');
  const revision = store.get('version');
  revision.onsuccess = () => {
    if (revision.result !== previous) {
      tx.abort();
      return;
    }
    store.put(next, 'version');
    store.put(snapshot, 'workspace');
    if (record) store.put(record, record.id);
    for (const id of remove) store.delete(id);
  };
  tx.oncomplete = () => {
    if (next === version) $('saved').textContent = '已保存到本机';
  };
  tx.onabort = () => {
    if ($('saved').classList.contains('error')) return;
    storageError(tx.error
      ? '保存失败，请检查浏览器存储空间和权限。' + tx.error.message
      : '未保存，其他标签页已修改数据。请复制当前改动后刷新。');
  };
  return tx;
}

function button(label, onClick, className = '') {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = className;
  node.textContent = label;
  node.onclick = onClick;
  return node;
}

function methodLabel(method) {
  const label = document.createElement('b');
  label.textContent = method;
  label.dataset.method = method;
  return label;
}

function library(showHistory) {
  $('collections').setAttribute('aria-pressed', !showHistory);
  $('history').setAttribute('aria-pressed', showHistory);
  $('library').hidden = showHistory;
  $('logs').hidden = !showHistory;
}
$('collections').onclick = () => library(false);
$('history').onclick = () => library(true);

function renderTree() {
  $('tree').replaceChildren();
  $('group').replaceChildren();
  for (const group of state.groups) {
    $('group').add(new Option(group, group));
    const row = document.createElement('div');
    row.className = 'row folder';
    const name = document.createElement('strong');
    name.textContent = group;
    const edit = button('···', () => editGroup(group), 'plain');
    edit.title = '管理集合 ' + group;
    const add = button('＋', () => create(newRequest(group)), 'plain');
    add.title = '在此集合中新建请求';
    row.append(name, edit, add);
    $('tree').append(row);
    for (const item of state.requests.filter(r => r.group === group)) {
      const link = button('', () => {
        if (state.current === item.id) return;
        state.current = item.id;
        openRequest();
        save();
      }, 'item');
      const label = document.createElement('span');
      label.textContent = title(item);
      link.append(methodLabel(item.method), label);
      link.setAttribute('aria-pressed', item.id === state.current);
      $('tree').append(link);
    }
  }
  $('group').value = active().group;
}

function editGroup(group) {
  $('groupTitle').textContent = group ? '管理集合' : '新建集合';
  const name = $('groupName');
  name.value = group || '';
  name.setCustomValidity('');
  name.oninput = () => name.setCustomValidity('');
  $('removeGroup').hidden = !group || state.groups.length === 1;
  $('removeGroup').onclick = () => {
    if (!confirm('删除集合「' + group + '」和其中的全部请求？历史记录仍会保留。')) return;
    state.groups = state.groups.filter(g => g !== group);
    state.requests = state.requests.filter(r => r.group !== group);
    $('collection').close();
    afterDelete();
  };
  $('groupForm').onsubmit = event => {
    event.preventDefault();
    const next = name.value.trim();
    if (!next || (next !== group && state.groups.includes(next))) {
      name.setCustomValidity('请输入非空且不重复的集合名称');
      name.reportValidity();
      return;
    }
    $('collection').close();
    if (!group) {
      state.groups.push(next);
      create(newRequest(next));
    } else {
      state.groups[state.groups.indexOf(group)] = next;
      for (const item of state.requests) if (item.group === group) item.group = next;
      renderTree();
      save();
    }
  };
  $('collection').showModal();
  name.select();
}
$('addGroup').onclick = () => editGroup();

function create(item) {
  state.requests.push(item);
  state.current = item.id;
  library(false);
  openRequest();
  save();
  $('name').focus();
  $('name').select();
}
$('add').onclick = () => create(newRequest(active().group));
$('duplicate').onclick = () => create({ ...structuredClone(active()), id: uid(), name: title(active()) + ' 副本' });

function afterDelete() {
  if (!state.requests.length) state.requests.push(newRequest(state.groups[0]));
  if (!active()) state.current = state.requests[0].id;
  openRequest();
  save();
}
$('remove').onclick = () => {
  if (!confirm('删除「' + title(active()) + '」？历史记录仍会保留。')) return;
  state.requests = state.requests.filter(r => r.id !== state.current);
  afterDelete();
};

function renderPairs(id, rows) {
  const box = $(id);
  box.replaceChildren();
  const hints = {
    params: ['参数名', '参数值'], headers: ['请求头名称', '请求头值'],
    form: ['字段名', '字段值'], variables: ['变量名', '变量值']
  };
  function addRow(item) {
    const row = document.createElement('div');
    row.className = 'pair';
    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.checked = item.enabled;
    enabled.setAttribute('aria-label', '启用此行');
    row.append(enabled);
    for (const [i, field] of ['key', 'value'].entries()) {
      const input = document.createElement('input');
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.value = item[field];
      input.placeholder = hints[id][i];
      input.setAttribute('aria-label', input.placeholder);
      row.append(input);
    }
    const remove = button('×', () => {
      rows.splice(rows.indexOf(item), 1);
      row.remove();
      updateTabs();
      save();
    }, 'plain danger');
    remove.title = '移除此行';
    remove.disabled = !rows.includes(item);
    row.append(remove);
    row.oninput = () => {
      if (remove.disabled) {
        rows.push(item);
        remove.disabled = false;
        addRow({ key: '', value: '', enabled: true });
      }
      item.enabled = enabled.checked;
      item.key = row.children[1].value;
      item.value = row.children[2].value;
      updateTabs();
      save();
    };
    box.append(row);
  }
  for (const row of rows) addRow(row);
  addRow({ key: '', value: '', enabled: true });
}

function envOptions() {
  $('env').replaceChildren(...state.environments.map(e => new Option(e.name.trim() || '未命名环境', e.id)));
  $('env').value = state.env;
}

function editEnvironment() {
  $('envName').value = environment().name;
  $('removeEnv').disabled = state.environments.length === 1;
  renderPairs('variables', environment().variables);
}
$('env').onchange = () => {
  state.env = $('env').value;
  save();
};
$('manage').onclick = () => {
  editEnvironment();
  $('environment').showModal();
};
$('envName').oninput = () => {
  environment().name = $('envName').value;
  envOptions();
  save();
};
$('addEnv').onclick = () => {
  state.env = uid();
  state.environments.push({ id: state.env, name: '新环境', variables: [] });
  envOptions();
  editEnvironment();
  $('envName').select();
  save();
};
$('removeEnv').onclick = () => {
  if (!confirm('删除当前环境及其变量？历史记录仍会保留。')) return;
  state.environments = state.environments.filter(e => e.id !== state.env);
  state.env = state.environments[0].id;
  envOptions();
  editEnvironment();
  save();
};
for (const close of document.querySelectorAll('.close')) close.onclick = () => close.closest('dialog').close();

const transfer = $('transferDialog');
const action = $('transferAction');
let available, plan;

function listEntries(list, entries, selectable) {
  list.replaceChildren();
  for (const [index, entry] of entries.entries()) {
    const row = document.createElement(selectable ? 'label' : 'div');
    if (selectable) {
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = true;
      check.value = index;
      row.append(check);
    }
    const kind = document.createElement('small');
    kind.textContent = entry.kind === 'collection' ? '集合' : '环境';
    const name = document.createElement('span');
    name.textContent = entry.name || '未命名环境';
    const count = document.createElement('small');
    count.textContent = entry.kind === 'collection'
      ? entry.requests.length + ' 个请求' : entry.variables.length + ' 个变量';
    row.append(kind, name, count);
    list.append(row);
  }
}

function selectedEntries() {
  return Array.from($('exportList').querySelectorAll(':checked'), input => available[input.value]);
}
function updateSelection() {
  const count = selectedEntries().length;
  $('selectedCount').textContent = '已选 ' + count + ' / ' + available.length;
  $('selectAll').checked = count === available.length;
  $('selectAll').indeterminate = count > 0 && count < available.length;
  action.disabled = !count;
  action.textContent = count > 1 ? '下载 ZIP' : '下载 JSON';
}
$('selectAll').onchange = () => {
  for (const box of $('exportList').querySelectorAll('input')) box.checked = $('selectAll').checked;
  updateSelection();
};
$('exportList').onchange = updateSelection;

function transferTab(importing) {
  $('importTab').setAttribute('aria-pressed', importing);
  $('exportTab').setAttribute('aria-pressed', !importing);
  $('exportPane').hidden = importing;
  $('importPane').hidden = !importing;
  $('transferError').textContent = '';
  if (importing) {
    action.disabled = !plan;
    action.textContent = '确认导入';
  } else updateSelection();
}
$('exportTab').onclick = () => transferTab(false);
$('importTab').onclick = () => transferTab(true);
$('transfer').onclick = () => {
  available = choices(state);
  listEntries($('exportList'), available, true);
  transferTab(false);
  transfer.showModal();
};
transfer.onclose = () => {
  plan = available = null;
  $('importFiles').value = '';
  $('preview').hidden = true;
  $('importList').replaceChildren();
};

function busy(working) {
  transfer.inert = working;
  transfer.setAttribute('aria-busy', working);
}
transfer.oncancel = event => {
  if (transfer.inert) event.preventDefault();
};
async function previewFiles(files) {
  if (!files.length || transfer.inert) return;
  busy(true);
  plan = null;
  $('preview').hidden = true;
  $('transferError').textContent = '';
  try {
    plan = planImport(state, await readFiles(files), newRequest);
    listEntries($('importList'), plan.entries, false);
    $('importNotes').textContent = [...plan.notes].join(' ');
    $('preview').hidden = false;
  } catch (error) {
    $('transferError').textContent = error.message;
  } finally {
    $('importFiles').value = '';
    action.disabled = !plan;
    busy(false);
  }
}
$('importFiles').onchange = event => previewFiles([...event.target.files]);
$('drop').ondragover = event => {
  event.preventDefault();
  $('drop').classList.add('over');
};
$('drop').ondragleave = () => $('drop').classList.remove('over');
$('drop').ondrop = event => {
  event.preventDefault();
  $('drop').classList.remove('over');
  previewFiles([...event.dataTransfer.files]);
};

action.onclick = async () => {
  busy(true);
  $('transferError').textContent = '';
  try {
    if ($('importPane').hidden) {
      const { name, blob } = await prepareExport(selectedEntries(), $('format').value);
      const link = document.createElement('a');
      link.download = name;
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } else {
      const next = plan.workspace;
      // Leave the current editor intact if the transaction conflicts or exceeds quota.
      const tx = save(null, [], next);
      if (!tx) throw new Error($('saved').textContent);
      await new Promise((resolve, reject) => {
        tx.addEventListener('complete', resolve);
        tx.addEventListener('abort', () => reject(new Error($('saved').textContent)));
      });
      state = next;
      envOptions();
      library(false);
      await openRequest();
      $('requestNotice').classList.remove('error');
      $('requestNotice').textContent = '已导入 ' + plan.entries.length + ' 项，原有数据已保留。';
    }
    transfer.close();
  } catch (error) {
    $('transferError').textContent = error.message;
  } finally {
    busy(false);
  }
};

function updateTabs() {
  const item = active();
  const noBody = ['GET', 'HEAD'].includes(item.method);
  $('bodyOptions').hidden = noBody;
  $('noBody').hidden = !noBody;
  $('payload').hidden = !['text', 'json'].includes(item.type);
  $('form').hidden = item.type !== 'form';
  $('basic').hidden = item.authType !== 'basic';
  $('bearer').hidden = item.authType !== 'bearer';
  $('method').dataset.method = item.method;
  for (const entry of $('tabs').children) {
    const key = entry.dataset.tab;
    entry.setAttribute('aria-pressed', item.tab === key);
    $(key).hidden = item.tab !== key;
    const count = key === 'body' ? !noBody && item.type !== 'none'
      : key === 'auth' ? item.authType !== 'none'
      : item[key].filter(r => r.enabled && r.key).length;
    entry.firstElementChild.textContent = count ? (count === true ? '•' : count) : '';
  }
}
for (const entry of $('tabs').children) {
  entry.onclick = () => {
    active().tab = entry.dataset.tab;
    updateTabs();
    save();
  };
}
const fields = ['name', 'group', 'method', 'url', 'type', 'payload', 'authType', 'token', 'user', 'password'];
for (const id of fields) {
  $(id).oninput = () => {
    active()[id] = $(id).value;
    if (['name', 'group', 'method'].includes(id)) renderTree();
    updateTabs();
    save();
  };
}

function renderHistory() {
  $('entries').replaceChildren();
  $('clear').disabled = !state.history.length;
  if (!state.history.length) $('entries').textContent = '还没有发送记录';
  for (const entry of state.history) {
    const show = button('', async () => {
      const log = await read(entry.id);
      if (!log) return storageError('其他标签页已清除这条历史记录，请刷新。');
      const { request, response } = log;
      $('summary').textContent = title(request) + ' · ' + entry.env + ' · ' + new Date(entry.time).toLocaleString();
      const details = [request.method + ' ' + request.url];
      for (const key of ['params', 'headers', 'form']) {
        if (!request[key].length) continue;
        details.push('', { params: '查询参数', headers: '请求头', form: '表单' }[key]);
        for (const pair of request[key]) {
          details.push(pair.key + (key === 'headers' ? ': ' : '=') + pair.value);
        }
      }
      if (['json', 'text'].includes(request.type)) details.push(request.payload);
      details.push('', describe(response), response.headers, '', response.text);
      $('snapshot').textContent = details.join('\n');
      $('restore').onclick = () => {
        $('record').close();
        create({ ...request, id: uid(), group: active().group });
      };
      $('record').showModal();
    }, 'item log');
    const name = document.createElement('span');
    name.textContent = entry.name;
    const meta = document.createElement('small');
    meta.textContent = entry.status + ' · ' + new Date(entry.time).toLocaleString();
    show.append(methodLabel(entry.method), name, meta);
    $('entries').append(show);
  }
}
$('clear').onclick = () => {
  if (!confirm('清空全部请求历史和响应？集合内的请求和环境变量仍会保留。')) return;
  const ids = state.history.map(log => log.id);
  state.history = [];
  renderHistory();
  showResponse(null);
  save(null, ids);
};

function describe(response) {
  const size = response.size < 1024 ? response.size + ' B' : (response.size / 1024).toFixed(1) + ' KiB';
  return [response.status, response.statusText, '·', response.ms + ' ms', '·', size,
    response.truncated ? '（超过 1 MiB，已截断）' : ''].filter(Boolean).join(' ');
}

function view(key) {
  for (const node of $('views').querySelectorAll('[data-view]')) {
    node.setAttribute('aria-pressed', node.dataset.view === key);
  }
  $('output').textContent = result[key] || (key === 'headers' ? '无可见响应头' : '无响应体');
  $('copy').disabled = !result[key];
  $('copy').textContent = '复制';
  $('output').scrollTop = 0;
}
for (const node of $('views').querySelectorAll('[data-view]')) node.onclick = () => view(node.dataset.view);
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('output').textContent);
    $('copy').textContent = '已复制';
  } catch (error) {
    $('copy').textContent = '复制失败，请手动复制';
    $('copy').title = error.message;
  }
};

function showResponse(response, message = '', failed = false, entry) {
  $('origin').textContent = entry ? '上次响应 · ' + entry.env + ' · ' + new Date(entry.time).toLocaleString() : '';
  $('result').hidden = !response;
  $('empty').hidden = !!response || !!message;
  $('stats').classList.toggle('error', failed || response?.status >= 400);
  $('stats').textContent = response ? describe(response) : message;
  $('output').textContent = '';
  result = null;
  if (!response) return;
  result = { raw: response.text, headers: response.headers };
  if (!response.truncated && /^\s*[\[{]/.test(response.text)) {
    try {
      // Keep the original numeric tokens (including 64-bit IDs) and escapes.
      JSON.parse(response.text);
      let depth = 0, padding = 0;
      result.pretty = response.text.replace(/"(?:[^"\\]|\\.)*"|\s+|\[\]|\{\}|[[\]{},:]/g, token => {
        if (/^\s/.test(token)) return '';
        if (token.length > 1) return token;
        if (token === ':') return ': ';
        const close = token === ']' || token === '}';
        if (close) depth--;
        else if (token !== ',') depth++;
        padding += depth * 2 + 1;
        if (padding > 4 * 1024 * 1024) throw new RangeError('格式化结果过大');
        const line = '\n' + '  '.repeat(depth);
        return close ? line + token : token + line;
      });
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
      $('stats').textContent += ' · 无法格式化为 JSON，显示原文';
    }
  }
  $('views').firstElementChild.hidden = !result.pretty;
  view(result.pretty ? 'pretty' : 'raw');
}

async function openRequest() {
  $('requestNotice').textContent = '';
  const item = active();
  for (const field of fields) $(field).value = item[field];
  for (const key of ['params', 'headers', 'form']) renderPairs(key, item[key]);
  renderTree();
  updateTabs();
  showResponse(null);
  const latest = state.history.find(h => h.requestId === item.id);
  if (latest) {
    const record = await read(latest.id);
    if (!controller && item === active() && state.history.includes(latest)) {
      if (!record) return storageError('其他标签页已清除这条历史记录，请刷新。');
      showResponse(record.response, '', false, latest);
    }
  }
}

function sending(busy) {
  $('send').hidden = busy;
  $('cancel').hidden = !busy;
  for (const area of document.querySelectorAll('#httpPanel aside, .environments, #httpPanel .name, #method, #url, .request-tools, #fields')) {
    area.inert = busy;
  }
}

function requestSnapshot() {
  const request = structuredClone(active());
  // Store only enabled request fields in history. Keep the editable draft intact.
  if (['GET', 'HEAD'].includes(request.method)) request.type = 'none';
  if (!['json', 'text'].includes(request.type)) request.payload = '';
  if (request.type !== 'form') request.form = [];
  if (request.authType !== 'bearer') request.token = '';
  if (request.authType !== 'basic') request.user = request.password = '';
  for (const key of ['params', 'headers', 'form']) {
    request[key] = request[key].filter(row => row.enabled && (row.key || row.value));
  }
  return request;
}

function curlDialog(command) {
  const manual = !!command;
  $('curlTitle').textContent = manual ? '手动复制 cURL' : '导入 cURL';
  $('curlHelp').textContent = manual
    ? '浏览器未允许写入剪贴板，请手动复制。命令可能包含令牌等敏感信息。'
    : '粘贴 Bash 或 Zsh 命令，另存到当前集合。只解析文本，不执行命令。请检查地址、变量和认证信息。';
  $('curlText').readOnly = manual;
  $('curlText').value = command;
  $('curlError').textContent = '';
  $('confirmCurl').hidden = manual;
  $('curlDialog').showModal();
  $('curlText').focus();
  if (manual) $('curlText').select();
}
$('curlDialog').onclose = () => { $('curlText').value = ''; };
$('importCurl').onclick = () => curlDialog('');
$('confirmCurl').onclick = () => {
  let parsed;
  try {
    parsed = parseCurl($('curlText').value);
  } catch (error) {
    $('curlError').textContent = error.message;
    return;
  }
  $('curlDialog').close();
  create({ ...newRequest(active().group), ...parsed });
  const skipped = parsed.headers.filter(h => !h.enabled).length;
  $('requestNotice').classList.remove('error');
  $('requestNotice').textContent = skipped
    ? '已导入。' + skipped + ' 个浏览器控制的请求头已取消勾选，发送和复制时将跳过。'
    : '已导入为新请求，尚未发送。';
};

$('copyCurl').onclick = async () => {
  const status = $('requestNotice');
  let command;
  try {
    command = toCurl(buildRequest(requestSnapshot(), environment().variables));
  } catch (error) {
    status.classList.add('error');
    status.textContent = error.message;
    return;
  }
  status.classList.remove('error');
  if (!navigator.clipboard) return curlDialog(command);
  try {
    await navigator.clipboard.writeText(command);
    status.textContent = '已复制 cURL。命令可能包含令牌，请勿分享，并留意终端历史。';
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    curlDialog(command);
  }
};

async function send() {
  if (controller) return;
  $('requestNotice').textContent = '';
  const request = requestSnapshot();
  let target;
  try {
    target = buildRequest(request, environment().variables);
  } catch (error) {
    showResponse(null, error.message, true);
    return;
  }
  const env = environment().name;
  controller = new AbortController();
  const timeout = setTimeout(() => controller.abort('timeout'), 30000);
  sending(true);
  showResponse(null, '正在发送…');
  let response;
  try {
    response = await sendRequest(target, controller.signal);
  } catch (error) {
    if (controller.signal.aborted) {
      showResponse(null, controller.signal.reason === 'timeout' ? '请求超时（30 秒）' : '已取消请求');
    } else {
      showResponse(null, '未能读取响应。若遇跨域限制，可复制 cURL 到终端执行。请先确认原请求是否已生效。' + error.message, true);
    }
    return;
  } finally {
    clearTimeout(timeout);
    controller = null;
    sending(false);
  }
  const id = uid();
  state.history.unshift({
    id, requestId: request.id, method: request.method, name: title(request), env,
    time: Date.now(), status: response.status
  });
  const removed = state.history.splice(30);
  save({ id, request, response }, removed.map(h => h.id));
  renderHistory();
  showResponse(response, '', false, state.history[0]);
}
$('send').onclick = send;
$('cancel').onclick = () => controller.abort();
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.repeat &&
      !$('httpPanel').hidden && !$('workspace').inert && !document.querySelector('dialog[open]') &&
      (event.target === document.body || $('request').contains(event.target))) {
    event.preventDefault();
    send();
  }
});

async function start() {
  if (location.origin === 'http://tools.hexiangup.com') {
    location.replace(location.href.replace(/^http:/, 'https:'));
    return;
  }
  const open = indexedDB.open('shawn-http', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('local');
  db = await new Promise((resolve, reject) => {
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const store = db.transaction('local').objectStore('local');
  const [saved, revision] = await Promise.all([read('workspace', store), read('version', store)]);
  if (saved) {
    state = saved;
    version = revision;
    $('saved').textContent = '已保存到本机';
  } else {
    const example = newRequest('我的集合');
    example.name = '示例请求';
    example.url = new URL('./example.json', location.href).href;
    const env = uid();
    state = {
      groups: [example.group], requests: [example], current: example.id,
      environments: [{ id: env, name: '默认环境', variables: [] }], env, history: []
    };
    save();
  }
  envOptions();
  renderHistory();
  await openRequest();
  $('workspace').inert = false;
  $('manage').disabled = false;
  $('transfer').disabled = false;
}

const ready = start().catch(error => storageError('无法打开本地数据，请检查浏览器存储权限。' + error.message));

export async function openInHttp(url, name = '') {
  await ready;
  if (!state || !active()) return;
  const draft = newRequest(active().group);
  draft.name = name || url;
  draft.url = url;
  create(draft);
  $('url').focus();
  $('requestNotice').classList.remove('error');
  $('requestNotice').textContent = '已新建请求草稿，尚未发送。';
}
