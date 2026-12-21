// Exchange only the editable HTTP data. Never resolve variables or serialize local IDs,
// previous responses, inactive authentication fields or scripts into a collection.
const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const pmPair = ({ key, value, enabled }) => ({ key, value, disabled: !enabled });
const bruPair = ({ key, value, enabled }) => ({ name: key, value, enabled });
const attribute = (key, value) => ({ key, value, type: 'string' });

function encodePart(value) {
  return new URLSearchParams([['', value]]).toString().slice(1).replace(/%7B%7B(.*?)%7D%7D/gi, match => decodeURIComponent(match));
}

function exportUrl(item) {
  if (!item.params.length) return { raw: item.url, query: [] };
  const [, base, search, hash] = /^([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(item.url);
  const query = [];
  if (search) {
    for (const part of search.split('&')) {
      const eq = part.indexOf('=');
      query.push(eq < 0 ? { key: part, value: null } : { key: part.slice(0, eq), value: part.slice(eq + 1) });
    }
  }
  for (const { key, value, enabled } of item.params) {
    query.push({ key: encodePart(key), value: encodePart(value), disabled: !enabled });
  }
  const suffix = query.filter(q => !q.disabled).map(q => q.value === null ? q.key : q.key + '=' + q.value).join('&');
  const raw = base + (suffix ? '?' + suffix : '') + (hash ? '#' + hash : '');
  const [, protocol, host, port, path] = /^(?:(https?):\/\/)?(\[[^\]]+\]|[^/]*?)(?::(\d+))?(?:\/(.*))?$/i.exec(base);
  return { raw, protocol, host: host.split('.'), port, path: path?.split('/'), query, hash };
}

function postmanItem(item) {
  const address = exportUrl(item);
  const request = {
    method: item.method,
    url: address.query.length ? address : address.raw,
    header: item.headers.map(pmPair)
  };
  if (item.authType === 'bearer') request.auth = { type: 'bearer', bearer: [attribute('token', item.token)] };
  if (item.authType === 'basic') request.auth = {
    type: 'basic', basic: [attribute('username', item.user), attribute('password', item.password)]
  };
  if (item.type === 'form') request.body = { mode: 'urlencoded', urlencoded: item.form.map(pmPair) };
  if (item.type === 'json' || item.type === 'text') {
    request.body = { mode: 'raw', raw: item.payload, options: { raw: { language: item.type } } };
  }
  return { name: item.name || '未命名请求', request };
}

function brunoItem(item, index) {
  const { raw, query } = exportUrl(item);
  const auth = { mode: item.authType };
  if (item.authType === 'bearer') auth.bearer = { token: item.token };
  if (item.authType === 'basic') auth.basic = { username: item.user, password: item.password };
  const body = { mode: item.type === 'form' ? 'formUrlEncoded' : item.type };
  if (item.type !== 'none') body[body.mode] = item.type === 'form' ? item.form.map(bruPair) : item.payload;
  const params = query.map(q => ({ name: q.key, value: q.value, enabled: !q.disabled, type: 'query' }));
  return {
    name: item.name || '未命名请求', type: 'http', seq: index + 1,
    request: { method: item.method, url: raw, params, headers: item.headers.map(bruPair), body, auth }
  };
}

export function exportCollection(name, requests, format) {
  const items = requests.map(r => ['GET', 'HEAD'].includes(r.method) ? { ...r, type: 'none' } : r);
  if (format === 'bruno') return { version: '1', name, items: items.map(brunoItem), environments: [] };
  return { info: { name, schema }, item: items.map(postmanItem) };
}

export function exportEnvironment(env, format) {
  const name = env.name.trim() || '未命名环境';
  if (format === 'bruno') return {
    info: { type: 'bruno-environment' }, name,
    variables: env.variables.map(v => ({ ...bruPair(v), type: 'text', secret: false }))
  };
  const values = env.variables.map(v => ({ ...pmPair(v), type: 'default', enabled: v.enabled }));
  return { id: crypto.randomUUID(), name, values, _postman_variable_scope: 'environment' };
}

function text(value) {
  if (value == null) return '';
  if (typeof value === 'object') throw new Error('字段应为文本、数字或布尔值。');
  return String(value);
}

function nameOf(obj) {
  const name = text(obj?.name).trim();
  if (!name) throw new Error('缺少集合、文件夹或环境名称。');
  return name;
}

function pairs(values = []) {
  if (!Array.isArray(values)) throw new Error('参数或变量列表格式错误。');
  return values.map(row => {
    if (row == null || (row.key == null && row.name == null)) throw new Error('参数或变量缺少名称。');
    return { key: text(row.key ?? row.name), value: text(row.value), enabled: row.enabled !== false && !row.disabled };
  });
}

function decodePart(value) {
  // Postman accepts both percent-encoded and literal percent characters.
  try {
    return decodeURIComponent(value.replaceAll('+', ' '));
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return value;
  }
}

function addressOf(request) {
  const url = request.url;
  if (typeof url === 'string') return url;
  if (!url || typeof url !== 'object') throw new Error('请求缺少 URL。');
  if (url.raw) return text(url.raw);
  const join = (parts, separator) => Array.isArray(parts) ? parts.map(text).join(separator) : text(parts);
  if (!url.host) throw new Error('请求缺少主机地址。');
  return (url.protocol ? text(url.protocol) + '://' : '') + join(url.host, '.') +
    (url.port ? ':' + text(url.port) : '') + (url.path ? '/' + join(url.path, '/') : '') +
    (url.hash ? '#' + text(url.hash) : '');
}

function importQuery(item, query) {
  // Preserve the original bytes up to the last non-canonical query element.
  // Moving flags, signatures or encoded {{...}} into the editable rows could change the request.
  const [, base, search, fragment] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(item.url);
  const rows = pairs(query);
  const enabled = rows.filter(row => row.enabled);
  const keys = new Set(rows.map(row => decodePart(row.key)));
  const active = new Set(enabled.map(row => decodePart(row.key)));
  const preserved = [], matched = [];
  for (const part of search ? search.split('&') : []) {
    const key = decodePart(part.split('=', 1)[0]);
    if (!keys.has(key)) preserved.push(part);
    else if (active.has(key)) matched.push(part);
  }
  let keep = 0;
  if (matched.length === enabled.length) {
    for (const [index, row] of enabled.entries()) {
      const canonical = encodePart(decodePart(row.key)) + '=' + encodePart(decodePart(row.value));
      if (matched[index] !== canonical || !row.key.trim()) keep = index + 1;
    }
    for (let i = 0; i < keep; i++) preserved.push(matched[i]);
  }
  item.url = base + (preserved.length ? '?' + preserved.join('&') : '') + (fragment ?? '');
  for (const row of rows) {
    if (row.enabled && keep > 0) {
      keep--;
      continue;
    }
    for (const key of ['key', 'value']) {
      const decoded = decodePart(row[key]);
      if (!decoded.includes('{{') || row[key].includes('{{')) row[key] = decoded;
    }
    item.params.push(row);
  }
}

function readRequest(request, inherited, notes) {
  if (typeof request === 'string') request = { url: request };
  const method = text(request.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method)) {
    throw new Error('不支持该请求方法。');
  }
  const item = { method, url: addressOf(request), params: [], type: 'none', authType: 'none' };
  if (/[\r\n]/.test(item.url)) throw new Error('请求地址包含换行符。');
  if (item.url && !/^(https?:\/\/|\{\{)/i.test(item.url)) throw new Error('仅支持 HTTP(S) 地址或环境变量。');
  const headers = request.header ?? request.headers ?? [];
  item.headers = typeof headers === 'string' ? headers.split(/\r?\n/).filter(Boolean).map(line => {
    const split = line.indexOf(':');
    if (split <= 0) throw new Error('请求头格式错误。');
    return { key: line.slice(0, split).trim(), value: line.slice(split + 1).trim(), enabled: true };
  }) : pairs(headers);

  const params = request.url?.query ?? request.params ?? request.query ?? [];
  if (!Array.isArray(params)) throw new Error('查询参数应为数组。');
  const query = params.filter(p => p.type !== 'path');
  if (query.length) importQuery(item, query);
  const paths = request.url?.variable ?? params.filter(p => p.type === 'path');
  for (const p of pairs(paths)) {
    if (!p.enabled || !p.value) continue;
    item.url = item.url.replace(/\/:([^/?#]+)/g, (part, key) => key === p.key ? '/' + p.value : part);
  }

  const auth = request.auth?.mode === 'inherit' ? inherited : request.auth ?? inherited;
  const type = auth?.type ?? auth?.mode;
  if (type && !['noauth', 'none', 'inherit'].includes(type)) {
    const config = auth[type];
    const field = key => text(Array.isArray(config) ? config.find(a => a.key === key)?.value : config?.[key]);
    if (type === 'bearer') {
      item.authType = 'bearer';
      item.token = field('token');
    } else if (type === 'basic') {
      item.authType = 'basic';
      item.user = field('username');
      item.password = field('password');
    } else if (type === 'apikey') {
      const target = ['query', 'queryparams'].includes(field('in') || field('placement')) ? item.params : item.headers;
      target.push({ key: field('key'), value: field('value'), enabled: true });
    } else throw new Error('不支持该认证类型。');
  }

  const body = request.body;
  if (body && !body.disabled && body.mode !== 'none') {
    if (body.mode === 'urlencoded' || body.mode === 'formUrlEncoded') {
      item.type = 'form';
      item.form = pairs(body[body.mode]);
    } else if (['raw', 'json', 'text', 'xml'].includes(body.mode)) {
      const language = body.options?.raw?.language ?? body.mode;
      item.type = language === 'json' ? 'json' : 'text';
      item.payload = text(body[body.mode]);
    } else throw new Error('不支持该请求体格式。');
  }
  if (request.script || request.tests) notes.add('脚本和测试不会导入或运行。');
  return item;
}

export function importDocument(data) {
  const groups = [], environments = [], notes = new Set();
  function environment(env) {
    const values = env.values ?? env.variables;
    if (!Array.isArray(values)) throw new Error('环境缺少变量列表。');
    const variables = pairs(values);
    if (values.some(v => v.secret && !v.value)) notes.add('有秘密变量的值为空，使用前请补填。');
    environments.push({ name: nameOf(env), variables });
  }
  function collection(source, bruno) {
    const name = nameOf(bruno ? source : source.info);
    const requests = [];
    function walk(node, path, inherited, depth = 0) {
      if (depth > 32) throw new Error('文件夹层级过深。');
      if (node.event?.length || node.root?.request?.script) notes.add('脚本和测试不会导入或运行。');
      const local = node.auth ?? node.root?.request?.auth;
      const auth = local?.mode === 'inherit' ? inherited : local ?? inherited;
      const items = bruno ? node.items : node.item;
      if (!Array.isArray(items)) throw new Error('集合内的请求列表格式错误。');
      for (const entry of items) {
        if (entry.item || entry.items) {
          walk(entry, path + nameOf(entry) + ' / ', auth, depth + 1);
          continue;
        }
        if (entry.event?.length) notes.add('脚本和测试不会导入或运行。');
        if (bruno && !['http', 'http-request'].includes(entry.type)) throw new Error('仅支持 Bruno HTTP 请求。');
        if (entry.request == null) throw new Error('集合中缺少请求内容。');
        const request = readRequest(entry.request, auth, notes);
        requests.push({ ...request, name: path + (text(entry.name) || '未命名请求') });
      }
    }
    walk(source, '', null);
    groups.push({ name, requests });
    if (!bruno && source.variable?.length) {
      environment({ name: name + ' · 集合变量', variables: source.variable });
      notes.add('集合变量将存为独立环境，不会与其他环境叠加。如果同时使用两种变量，请在发送前合并到同一环境。');
    }
    for (const env of source.environments ?? []) environment(env);
  }
  if (data?.info?.name && Array.isArray(data.item)) {
    collection(data, false);
  } else if (data?.name && String(data.version) === '1' && Array.isArray(data.items)) {
    collection(data, true);
  } else if (data?.name && (Array.isArray(data.variables) ||
      (Array.isArray(data.values) && [undefined, 'environment'].includes(data._postman_variable_scope)))) {
    environment(data);
  } else if (data?.info?.type === 'bruno-environment' && Array.isArray(data.environments)) {
    for (const env of data.environments) environment(env);
  } else if (Array.isArray(data) && data.every(env => Array.isArray(env?.variables))) {
    data.forEach(environment);
  } else {
    throw new Error('无法识别文件，请选择 Postman 或 Bruno 的集合或环境 JSON。');
  }
  return { groups, environments, notes: [...notes] };
}
