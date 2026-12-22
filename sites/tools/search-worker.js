// 后台文本搜索 Worker：按文档版本缓存文本与行索引，仅在查询变化时传输轻量查询串。
import {
  MAX_INDEXED_MATCHES,
  buildLineIndex,
  getLineSnippet,
  searchInText
} from './search-core.js?v=2';

let cachedVersion = -1;
let cachedText = '';
let cachedLineStarts = null;
let lastStarts = new Uint32Array(0);
let lastEnds = new Uint32Array(0);

function ensureLineIndex() {
  if (!cachedLineStarts) cachedLineStarts = buildLineIndex(cachedText);
  return cachedLineStarts;
}

self.onmessage = ({ data }) => {
  try {
    if (data.type === 'setDoc') {
      cachedVersion = data.version;
      cachedText = data.text || '';
      cachedLineStarts = null;
      lastStarts = new Uint32Array(0);
      lastEnds = new Uint32Array(0);
      return;
    }

    if (data.type === 'search') {
      if (data.version !== cachedVersion) {
        cachedVersion = data.version;
        cachedText = data.text ?? cachedText;
        cachedLineStarts = null;
      }
      const maxMatches = data.maxMatches || MAX_INDEXED_MATCHES;
      const result = searchInText(cachedText, data.query, data.options, maxMatches);
      lastStarts = result.starts;
      lastEnds = result.ends;

      const lineStarts = result.count ? ensureLineIndex() : new Uint32Array([0]);
      // 发送一份副本以零拷贝转移，同时保留 worker 内索引供分页片段请求
      const startsCopy = new Uint32Array(result.starts);
      const endsCopy = new Uint32Array(result.ends);
      const lineStartsCopy = new Uint32Array(lineStarts);

      self.postMessage({
        type: 'searchResult',
        id: data.id,
        version: cachedVersion,
        count: result.count,
        truncated: result.truncated,
        error: result.error,
        starts: startsCopy,
        ends: endsCopy,
        lineStarts: lineStartsCopy
      }, [startsCopy.buffer, endsCopy.buffer, lineStartsCopy.buffer]);
      return;
    }

    if (data.type === 'snippets') {
      const lineStarts = ensureLineIndex();
      const from = Math.max(0, data.offset | 0);
      const limit = Math.min(100, Math.max(1, data.limit | 0));
      const to = Math.min(lastStarts.length, from + limit);
      const items = [];
      for (let i = from; i < to; i++) {
        const s = lastStarts[i];
        const e = lastEnds[i];
        items.push({
          index: i,
          start: s,
          end: e,
          ...getLineSnippet(cachedText, lineStarts, s, e)
        });
      }
      self.postMessage({ type: 'snippetsResult', id: data.id, items });
    }
  } catch (error) {
    self.postMessage({ type: 'error', id: data.id, message: error.message || '搜索失败' });
  }
};
