import assert from 'node:assert/strict';
import test from 'node:test';
import { exportCollection, exportEnvironment, importDocument } from '../sites/network/formats.js';
import { choices, planImport, prepareExport, readFiles } from '../sites/network/transfer.js';
import { buildRequest } from '../sites/network/request.js';

const pair = (key, value, enabled = true) => ({ key, value, enabled });
const env = { name: '开发', variables: [pair('baseUrl', 'https://example.com'), pair('token', 'sample'), pair('unused', 'no', false)] };
const request = {
  method: 'POST', name: '编辑', url: '{{baseUrl}}/v1?x=one&x=two', authType: 'bearer', token: '{{token}}',
  type: 'json', payload: '{"id":9007199254740993}', params: [pair('q', '汉 字 +&'), pair('skip', 'x', false)],
  headers: [pair('X-Trace', 'yes'), pair('X-Old', 'no', false)]
};
function effective(item) {
  const draft = structuredClone(item);
  for (const field of ['headers', 'params', 'form']) {
    if (draft[field]) draft[field] = draft[field].filter(p => p.enabled);
  }
  return buildRequest(draft, env.variables);
}

for (const format of ['postman', 'bruno']) {
  test(format + ' 请求、认证、变量、特殊查询串可往返', () => {
    const input = [
      request,
      { ...request, url: 'https://example.com/?flag&signed=z%20x&raw=%7B%7Btoken%7D%7D#tab' },
      { ...request, method: 'PUT', type: 'form', form: [pair('a', '1'), pair('a', '2'), pair('off', '3', false)],
        authType: 'basic', user: 'editor', password: 'demo' },
      { ...request, method: 'PATCH', type: 'text', payload: 'one\ntwo', authType: 'none' }
    ];
    const file = exportCollection('接口', input, format);
    const result = importDocument(JSON.parse(JSON.stringify(file))).groups[0].requests;
    assert.deepEqual(result.map(effective), input.map(effective));
    assert.deepEqual(result[0].headers, request.headers);
    assert.deepEqual(importDocument(exportEnvironment(env, format)).environments, [env]);
    assert.ok(!JSON.stringify(file).includes('sample'));
  });

  test(format + ' 不导出历史、隐藏正文或未选中的认证信息', () => {
    const draft = { ...request, method: 'GET', payload: 'hidden-body', password: 'hidden-password', history: 'hidden-log' };
    const content = JSON.stringify(exportCollection('API', [draft], format));
    assert.doesNotMatch(content, /hidden-/);
  });

  test(format + ' 多项 ZIP、同名导入及截断检测', async () => {
    const state = {
      groups: ['API'], requests: [{ ...request, id: 'a', group: 'API' }], current: 'a',
      environments: [{ ...env, id: 'b' }], env: 'b', history: ['private']
    };
    const { name, blob } = await prepareExport(choices(state), format);
    const contents = await readFiles([new File([blob], name)]);
    const { workspace } = planImport(state, contents, group => ({ group, id: 'new' }));
    assert.deepEqual(workspace.groups, ['API', 'API (2)']);
    assert.equal(workspace.environments[1].name, '开发 (2)');
    assert.equal(workspace.requests[1].group, 'API (2)');
    assert.equal(state.requests.length, 1);
    assert.deepEqual(workspace.history, state.history);
    assert.equal(workspace.env, workspace.environments[1].id);
    await assert.rejects(readFiles([new File([blob.slice(0, -30)], name)]), /压缩包/);
  });
}

test('嵌套目录继承认证，不执行脚本或重复拼接参数', () => {
  const postman = {
    info: { name: 'API' }, auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] },
    event: [{ listen: 'prerequest', script: { exec: ['throw new Error()'] } }],
    item: [{ name: '目录', item: [{ name: '获取', request: {
      method: 'GET', url: { raw: '{{baseUrl}}/v1?q=1', query: [{ key: 'q', value: '1' }] }
    } }] }]
  };
  const { groups, notes } = importDocument(postman);
  const first = groups[0].requests[0];
  assert.equal(first.name, '目录 / 获取');
  assert.equal(first.token, '{{token}}');
  assert.equal(effective(first).url, 'https://example.com/v1?q=1');
  assert.match(notes[0], /脚本/);
  const bruno = {
    version: '1', name: 'API', root: { request: { auth: { mode: 'bearer', bearer: { token: '{{token}}' } } } },
    items: [{ type: 'folder', name: 'dir', root: { request: { auth: { mode: 'inherit' } } },
      items: [{ name: 'req', type: 'http', request: { url: 'https://example.com', auth: { mode: 'inherit' } } }] }]
  };
  assert.equal(importDocument(bruno).groups[0].requests[0].token, '{{token}}');
});

test('混合选择坏文件、未知格式和不支持的请求体时拒绝整批导入', async () => {
  const file = new File([JSON.stringify(exportEnvironment(env, 'postman'))], 'ok.json');
  await assert.rejects(readFiles([file, new File(['{'], 'bad.json')]), /bad.json/);
  assert.throws(() => importDocument({ item: [] }), /无法识别/);
  assert.throws(() => importDocument({
    info: { name: 'API' }, item: [{ request: { url: 'https://example.com', body: { mode: 'file' } } }]
  }), /请求体/);
});

test('参数表中的停用项不能通过原始 URL 重新启用', () => {
  const url = { raw: 'https://example.com/?skip=private', query: [{ key: 'skip', value: 'private', disabled: true }] };
  const postman = { info: { name: 'API' }, item: [{ request: { url } }] };
  const req = importDocument(postman).groups[0].requests[0];
  assert.equal(effective(req).url, 'https://example.com/');
  assert.equal(req.params[0].enabled, false);
});
