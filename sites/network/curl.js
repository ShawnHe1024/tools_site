import { browserHeader } from './request.js';

// Parse literal Bash/zsh arguments. No shell, substitutions or file access.
function splitCommand(source) {
  const input = source.replace(/\r\n/g, '\n').trim();
  const args = [];
  let word = '', quote = '', started = false;
  const escapes = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' };
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '\\' && quote !== "'") {
      const next = input[++i];
      if (!next) throw new Error('命令末尾的反斜杠不完整。');
      if (next === '\n') continue;
      if (quote === 'ansi') {
        if (!Object.hasOwn(escapes, next)) throw new Error('不支持这个转义字符，请直接粘贴文本。');
        word += escapes[next];
      } else {
        if (quote === '"' && !/["\\$\x60]/.test(next)) word += '\\';
        word += next;
      }
      started = true;
    } else if (quote && ch === (quote === 'ansi' ? "'" : quote)) {
      quote = '';
    } else if (!quote && (ch === '"' || ch === "'" || (ch === '$' && input[i + 1] === "'"))) {
      quote = ch === '$' ? 'ansi' : ch;
      if (quote === 'ansi') i++;
      started = true;
    } else if (!quote && /[ \t]/.test(ch)) {
      if (started) args.push(word);
      word = '';
      started = false;
    } else {
      if ((!quote && /[;&|<>()\n]/.test(ch)) ||
          ((!quote || quote === '"') && (ch === '\x60' || (ch === '$' && /[({\w]/.test(input[i + 1] || ''))))) {
        throw new Error('仅支持一条 cURL 命令。请用单引号包住地址和数据，不支持 Shell 变量、管道和命令替换。');
      }
      word += ch;
      started = true;
    }
  }
  if (quote) throw new Error('引号未闭合。');
  if (started) args.push(word);
  return args;
}

const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export function parseCurl(source) {
  const args = splitCommand(source);
  if (args[0] !== 'curl') throw new Error('请粘贴以 curl 开头的完整命令。');
  const draft = { headers: [], authType: 'none', type: 'none' };
  const parts = [];
  let get = false, json = false, head = false;
  function addHeader(name, value) {
    const key = name.trim();
    if (!/^[!#$%&'*+.^_\x60|~\w-]+$/.test(key) || /[\r\n]/.test(value)) {
      throw new Error('请求头格式无效，请使用 -H "名称: 值"。');
    }
    if (key.toLowerCase() === 'authorization' && /^Bearer\s+\S/i.test(value)) {
      if (draft.authType !== 'none') throw new Error('请只保留一种认证方式。');
      draft.authType = 'bearer';
      draft.token = value.replace(/^Bearer\s+/i, '');
    } else {
      draft.headers.push({ key, value, enabled: !browserHeader.test(key) });
    }
  }
  const header = name => draft.headers.find(h => h.key.toLowerCase() === name);
  for (let i = 1; i < args.length; i++) {
    let flag = args[i], attached;
    if (/^--[\w-]+=/.test(flag)) {
      const equal = flag.indexOf('=');
      attached = flag.slice(equal + 1);
      flag = flag.slice(0, equal);
    } else if (/^-[XHduAbe].+/.test(flag)) {
      attached = flag.slice(2);
      flag = flag.slice(0, 2);
    }
    if (attached === undefined && flag.startsWith('-')) {
      if (/^-[qgisSvfLGI]+$/.test(flag) || ['--get', '--head', '--location', '--compressed',
          '--globoff', '--disable', '--silent', '--show-error', '--include', '--verbose', '--fail'].includes(flag)) {
        get ||= flag === '--get' || (!flag.startsWith('--') && flag.includes('G'));
        head ||= flag === '--head' || (!flag.startsWith('--') && flag.includes('I'));
        continue;
      }
    }
    let value;
    if (!flag.startsWith('-')) {
      value = flag;
      flag = '--url';
    } else {
      if (!['--url', '-X', '--request', '-H', '--header', '-u', '--user', '-b', '--cookie',
            '-A', '--user-agent', '-e', '--referer', '-d', '--data', '--data-ascii', '--data-raw',
            '--data-binary', '--data-urlencode', '--json'].includes(flag)) {
        throw new Error('暂不支持选项 ' + flag + '，请移除后再导入。');
      }
      value = attached ?? args[++i];
      if (value === undefined) throw new Error(flag + ' 缺少参数。');
    }
    if (value.includes('\0')) throw new Error('不支持二进制数据。');
    if (flag === '--url') {
      if (draft.url) throw new Error('一次只能导入一个请求地址。');
      draft.url = value;
    } else if (flag === '-X' || flag === '--request') {
      draft.method = value.toUpperCase();
      if (!methods.includes(draft.method)) throw new Error('不支持这个 HTTP 方法。');
    } else if (flag === '-H' || flag === '--header') {
      const match = /^([^:]+?)(?::[ \t]*(.+)|;)$/.exec(value);
      if (!match) throw new Error('请使用完整的请求头，不支持文件或删除默认头。');
      addHeader(match[1], match[2] || '');
    } else if (flag === '-u' || flag === '--user') {
      const colon = value.indexOf(':');
      if (colon < 0 || draft.authType !== 'none') throw new Error('Basic 认证请使用一次 -u 用户名:密码。');
      draft.authType = 'basic';
      draft.user = value.slice(0, colon);
      draft.password = value.slice(colon + 1);
    } else if (flag === '-b' || flag === '--cookie') {
      if (!value.includes('=')) throw new Error('不支持读取 Cookie 文件。');
      addHeader('Cookie', value);
    } else if (flag === '-A' || flag === '--user-agent') addHeader('User-Agent', value);
    else if (flag === '-e' || flag === '--referer') addHeader('Referer', value);
    else {
      if (flag !== '--data-raw' && value.startsWith('@')) throw new Error('不支持读取本地文件，请直接粘贴正文。');
      if (flag === '--data-urlencode') {
        const eq = value.indexOf('=');
        if (eq < 0 && value.includes('@')) throw new Error('不支持读取本地文件。');
        const encoded = encodeURIComponent(value.slice(eq + 1))
          .replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
          .replaceAll('%20', '+');
        value = (eq > 0 ? value.slice(0, eq + 1) : '') + encoded;
      }
      if (flag === '--json') json = true;
      else if (parts.length) parts.push('&');
      parts.push(value);
    }
  }
  if (!draft.url || !/^https?:\/\//i.test(draft.url) || !URL.canParse(draft.url) || /[\r\n]/.test(draft.url)) {
    throw new Error('请指定完整的 HTTP 或 HTTPS 地址。');
  }
  const url = new URL(draft.url);
  if (url.username || url.password) throw new Error('地址中请勿包含密码，请使用 -u 用户名:密码。');
  draft.name = (url.host + (url.pathname === '/' ? '' : url.pathname)).slice(0, 100);
  draft.method ||= head ? 'HEAD' : parts.length && !get ? 'POST' : 'GET';
  if (head && draft.method !== 'HEAD') throw new Error('请勿同时指定 HEAD 和其他请求方法。');
  if (json && !header('accept')) addHeader('Accept', 'application/json');
  const body = parts.join('');
  if (get && parts.length) {
    url.search += (url.search ? '&' : '') + body;
    draft.url = url.href;
  } else if (parts.length) {
    if (['GET', 'HEAD'].includes(draft.method)) throw new Error('GET 和 HEAD 不能携带请求体，可使用 -G 将参数放入地址。');
    if (!header('content-type')) addHeader('Content-Type', json ? 'application/json' : 'application/x-www-form-urlencoded');
    const type = header('content-type').value.split(';')[0].trim().toLowerCase();
    // Preserve non-canonical encodings as raw text so signatures and bytes survive a round trip.
    const form = type === 'application/x-www-form-urlencoded' && body && new URLSearchParams(body);
    if (form && form.toString() === body &&
        [...form.keys()].every(key => key && key === key.trim())) {
      draft.type = 'form';
      draft.form = Array.from(form, ([key, value]) => ({ key, value, enabled: true }));
    } else {
      draft.type = /[/+]json$/.test(type) ? 'json' : 'text';
      draft.payload = body;
    }
  }
  draft.tab = draft.type !== 'none' ? 'body' : draft.headers.length ? 'headers' : draft.authType !== 'none' ? 'auth' : 'params';
  return draft;
}

function quote(value) {
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(value)) throw new Error('命令中有终端控制字符，请检查输入。');
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function toCurl({ url, method, headers, body }) {
  const verb = method === 'HEAD' ? '--head' : '--request ' + quote(method);
  const lines = ['curl -q --globoff ' + verb + ' --url ' + quote(url)];
  for (const [name, value] of headers) {
    lines.push('-H ' + quote(value ? name + ': ' + value : name + ';'));
  }
  if (body !== undefined) {
    if (!headers.some(([key]) => key.toLowerCase() === 'content-type')) {
      lines.push("-H 'content-type: text/plain;charset=UTF-8'");
    }
    lines.push('--data-raw ' + quote(body));
  }
  return lines.join(' \\\n  ');
}
