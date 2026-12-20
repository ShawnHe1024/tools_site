export function buildRequest(draft, variables) {
  const values = new Map();
  for (const { key, value, enabled } of variables) {
    if (!enabled || !key.trim()) continue;
    if (values.has(key.trim())) throw new Error('当前环境有重名变量，请检查环境变量。');
    values.set(key.trim(), value);
  }
  const resolve = text => text.replace(/\{\{([^{}]+)\}\}/g, (match, name) => {
    if (!values.has(name.trim())) throw new Error('当前环境未设置 ' + match);
    return values.get(name.trim());
  });
  function pairs(rows) {
    return rows.map(row => {
      const key = resolve(row.key).trim();
      if (!key) throw new Error('请填写已启用行的名称。');
      return [key, resolve(row.value)];
    });
  }

  const address = resolve(draft.url).trim();
  if (!/^https?:\/\//i.test(address) || !URL.canParse(address)) {
    throw new Error('请填写完整的 http:// 或 https:// 接口地址。');
  }
  const url = new URL(address);
  if (url.username || url.password) throw new Error('请在「认证」中填写用户名和密码。');
  const query = new URLSearchParams(pairs(draft.params)).toString();
  if (query) url.search += (url.search ? '&' : '') + query;
  const headers = new Headers();
  for (const [key, value] of pairs(draft.headers)) {
    if (/^(cookie|host|content-length|origin|referer|connection|accept-encoding|transfer-encoding|sec-.*|proxy-.*)$/i.test(key)) {
      throw new Error(key + ' 由浏览器控制，请移除或取消勾选。');
    }
    headers.append(key, value);
  }
  if (draft.authType !== 'none' && headers.has('Authorization')) {
    throw new Error('请求头已包含 Authorization，请勿重复设置认证。');
  }
  if (draft.authType === 'bearer') headers.set('Authorization', 'Bearer ' + resolve(draft.token));
  if (draft.authType === 'basic') {
    const login = resolve(draft.user) + ':' + resolve(draft.password);
    const bytes = new TextEncoder().encode(login);
    headers.set('Authorization', 'Basic ' + btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')));
  }

  const { method, type } = draft;
  let body;
  if (type !== 'none') {
    if (type === 'form') {
      body = new URLSearchParams(pairs(draft.form));
    } else {
      body = resolve(draft.payload);
      if (type === 'json') {
        try {
          JSON.parse(body);
        } catch (error) {
          throw new Error('请求体 JSON 格式错误。' + error.message);
        }
        if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      }
    }
  }
  return new Request(url, {
    method, headers, body, credentials: 'omit', referrerPolicy: 'no-referrer',
    cache: 'no-store', redirect: 'error'
  });
}

// Stop reading at the preview limit, including for responses without Content-Length.
export async function readResponse(response) {
  const limit = 1024 * 1024;
  const decoder = new TextDecoder();
  let text = '', size = 0, truncated = false;
  if (response.body) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = value.subarray(0, limit - size);
      text += decoder.decode(bytes, { stream: true });
      size += bytes.length;
      if (bytes.length < value.length) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
    text += decoder.decode();
  }
  const headers = Array.from(response.headers, ([key, value]) => key + ': ' + value).join('\n');
  return { status: response.status, statusText: response.statusText, headers, text, size, truncated };
}
