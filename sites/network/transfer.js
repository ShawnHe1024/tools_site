import { exportCollection, exportEnvironment, importDocument } from './formats.js';

const limit = 20 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export function choices(state) {
  // Put the active collection and environment first for a move to another browser.
  const current = state.requests.find(r => r.id === state.current);
  return [
    ...state.groups.map(name => ({
      kind: 'collection', name, active: current.group === name,
      requests: state.requests.filter(r => r.group === name)
    })),
    ...state.environments.map(e => ({ ...e, kind: 'environment', active: state.env === e.id }))
  ].sort((a, b) => Number(b.active) - Number(a.active));
}

export async function prepareExport(selected, format) {
  const files = {};
  let total = 0;
  for (const [index, entry] of selected.entries()) {
    const data = entry.kind === 'collection'
      ? exportCollection(entry.name, entry.requests, format)
      : exportEnvironment(entry, format);
    const base = (entry.name.trim() || '未命名').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 60);
    const prefix = selected.length === 1 ? '' : String(index + 1).padStart(3, '0') + '-';
    const name = prefix + base + '.' + format + '_' + entry.kind + '.json';
    const bytes = encoder.encode(JSON.stringify(data, null, 2));
    total += bytes.length;
    if (total > limit) throw new Error('导出的 JSON 总量超过 20 MiB，请分批选择。');
    if (selected.length === 1) return { name, blob: new Blob([bytes], { type: 'application/json' }) };
    files[name] = bytes;
  }
  const { zipSync } = await import('./vendor/fflate.mjs');
  const archive = zipSync(files);
  return { name: 'http-' + format + '.zip', blob: new Blob([archive], { type: 'application/zip' }) };
}

// A stream can stop cleanly at a file boundary even if the rest of the ZIP
// never arrived. Require the central directory and compare its entry count.
function archiveCount(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pos = bytes.length - 22; pos >= Math.max(0, bytes.length - 65557); pos--) {
    if (view.getUint32(pos, true) !== 0x06054b50) continue;
    if (pos + 22 + view.getUint16(pos + 20, true) !== bytes.length) continue;
    if (view.getUint32(pos + 12, true) + view.getUint32(pos + 16, true) !== pos) break;
    return view.getUint16(pos + 10, true);
  }
  throw new Error('压缩包不完整或格式不支持，请重新选择。');
}

export async function readFiles(files) {
  const result = { groups: [], environments: [], notes: new Set() };
  let size = 0;
  function account(length) {
    size += length;
    if (size > limit) throw new Error('所选 JSON 解压后超过 20 MiB，请分批导入。');
  }
  function parse(name, bytes) {
    try {
      const doc = importDocument(JSON.parse(decoder.decode(bytes)));
      for (const g of doc.groups) result.groups.push(g);
      for (const env of doc.environments) result.environments.push(env);
      for (const note of doc.notes) result.notes.add(note);
    } catch (error) {
      const reason = error instanceof SyntaxError ? 'JSON 格式错误。' : error.message;
      throw new Error(name + ' · ' + reason);
    }
  }
  for (const file of files) {
    if (file.size > limit + 1024 * 1024) throw new Error('文件过大，请分批导入。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (/\.json$/i.test(file.name)) {
      account(bytes.length);
      parse(file.name, bytes);
    } else if (/\.zip$/i.test(file.name)) {
      const { Unzip, UnzipInflate } = await import('./vendor/fflate.mjs');
      const expected = archiveCount(bytes);
      let pending = 0, count = 0, entries = 0;
      const archive = new Unzip(entry => {
        entries++;
        if (!/\.json$/i.test(entry.name) || /(^|\/)(__MACOSX\/|\._)/.test(entry.name)) return;
        pending++;
        count++;
        const chunks = [];
        let length = 0;
        entry.ondata = (error, data, final) => {
          if (error) throw error;
          account(data.length);
          length += data.length;
          chunks.push(data);
          if (!final) return;
          const joined = new Uint8Array(length);
          let offset = 0;
          for (const chunk of chunks) {
            joined.set(chunk, offset);
            offset += chunk.length;
          }
          parse(entry.name, joined);
          pending--;
        };
        entry.start();
      });
      archive.register(UnzipInflate);
      // Bound decoded data even if a ZIP header lies about its uncompressed size.
      for (let i = 0; i < bytes.length; i += 4096) archive.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
      if (!count || pending || entries !== expected) throw new Error(file.name + ' · 压缩包不完整或不含 JSON。');
    } else throw new Error('请选择 JSON 或 ZIP 文件。');
  }
  if (!result.groups.length && !result.environments.length) throw new Error('没有可导入的集合或环境。');
  return result;
}

// Allocate new IDs and names without modifying the workspace until confirmation.
export function planImport(state, data, newRequest) {
  if (state.groups.length + data.groups.length > 1000 || state.environments.length + data.environments.length > 1000 ||
      state.requests.length + data.groups.reduce((sum, g) => sum + g.requests.length, 0) > 5000) {
    throw new Error('导入后最多可有 1,000 个集合、1,000 个环境、5,000 个请求。请缩小导入范围。');
  }
  const groups = new Set(state.groups);
  const envNames = new Set(state.environments.map(e => e.name.trim()));
  function unique(set, name) {
    let next = name;
    for (let n = 2; set.has(next); n++) next = name + ' (' + n + ')';
    set.add(next);
    return next;
  }
  const requests = [];
  const entries = [];
  for (const group of data.groups) {
    const name = unique(groups, group.name);
    entries.push({ kind: 'collection', name, requests: group.requests });
    for (const item of group.requests) requests.push({ ...newRequest(name), ...item });
  }
  const environments = data.environments.map(env => {
    const name = unique(envNames, env.name);
    entries.push({ kind: 'environment', name, variables: env.variables });
    return { ...env, name, id: crypto.randomUUID() };
  });
  return {
    entries, notes: data.notes,
    workspace: {
      ...state, groups: [...groups], requests: state.requests.concat(requests),
      current: requests[0]?.id ?? state.current,
      environments: state.environments.concat(environments), env: environments[0]?.id ?? state.env
    }
  };
}
