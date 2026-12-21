import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCurl, toCurl } from '../sites/network/curl.js';
import { buildRequest } from '../sites/network/request.js';

const url = 'https://example.com/echo';
function request(source) {
  return buildRequest({ params: [], ...parseCurl(source) }, []);
}

test('JSON、重复参数和 Bearer 认证往返不变', () => {
  const source = "curl --url '" + url + "?a=1&a=2' \\\n  -H 'Authorization: Bearer demo' --json '{\"id\":9007199254740993}'";
  const result = request(source);
  assert.equal(result.method, 'POST');
  assert.equal(result.url, url + '?a=1&a=2');
  assert.equal(result.body, '{"id":9007199254740993}');
  assert.equal(Object.fromEntries(result.headers).authorization, 'Bearer demo');
  assert.deepEqual(request(toCurl(result)), result);
});

test('Shell 引号、换行、@ 和美元符号作为正文保留', () => {
  const body = "@text\nO'Reilly $HOME";
  const cmd = toCurl({ url, method: 'PATCH', headers: [], body });
  assert.ok(cmd.endsWith("--data-raw '@text\nO'\\''Reilly $HOME'"));
  assert.equal(request(cmd).body, body);
});

test('查询参数、表单、Basic 和 HEAD', () => {
  const query = request('curl -G --data-urlencode "q=a b&c" ' + url);
  assert.equal(query.url, url + '?q=a+b%26c');
  assert.equal(query.method, 'GET');
  const form = request('curl -u demo:test -d a=1 -d a=2 ' + url);
  assert.equal(form.body, 'a=1&a=2');
  assert.equal(Object.fromEntries(form.headers).authorization, 'Basic ZGVtbzp0ZXN0');
  assert.deepEqual(request(toCurl(form)), form);
  assert.equal(request(toCurl(request('curl -I ' + url))).method, 'HEAD');
});

test('浏览器控制的请求头在导入时默认停用', () => {
  const { headers } = parseCurl('curl -b "sid=test" -H "Host: example.com" -H "X-Id: 1" ' + url);
  assert.deepEqual(headers.map(h => h.enabled), [false, false, true]);
});

test('拒绝多条命令、命令替换、文件参数和非 HTTP 地址', () => {
  for (const suffix of ['; date', '| cat', '\ncurl ' + url, ' -d "$(date)"', ' -H @file', ' -d @file', ' -K config', ' -d "']) {
    assert.throws(() => parseCurl('curl ' + url + suffix));
  }
  assert.throws(() => parseCurl('curl file:///tmp/file'));
});
