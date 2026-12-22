// 后台对比 Worker：支持常规文本/JSON/JSONL/Markdown 深度对比，以及超大文件（>20 MiB）流式逐行一致性校验与差异抽样。
import {
  compareContents,
  formatCanonicalJson,
  parseJsonLossless
} from './diff-core.js?v=2';

const STREAM_CHUNK = 2 * 1024 * 1024;
const MAX_STREAM_DIFF_ROWS = 5000;
const MAX_PREVIEW_CHARS = 2048;

let cancelled = false;

function clipLine(str) {
  return str.length > MAX_PREVIEW_CHARS ? str.slice(0, MAX_PREVIEW_CHARS) + '…（截断）' : str;
}

class LineReader {
  constructor(source) {
    this.isFile = typeof Blob !== 'undefined' && source instanceof Blob;
    this.file = this.isFile ? source : null;
    this.text = this.isFile ? '' : String(source || '');
    this.size = this.isFile ? source.size : this.text.length;
    this.offset = 0;
    this.decoder = new TextDecoder('utf-8', { fatal: true });
    this.buffer = '';
    this.lines = [];
    this.cursor = 0;
    this.done = false;
    this.lineNo = 0;
    this.firstChunk = true;
  }

  async nextLine() {
    while (this.cursor >= this.lines.length) {
      if (this.done) return null;
      this.cursor = 0;
      this.lines = [];
      if (this.isFile) {
        if (this.offset >= this.file.size) {
          const tail = this.decoder.decode();
          this.buffer += tail;
          this.done = true;
          if (this.buffer.length) this.lines.push(this.buffer);
          this.buffer = '';
          break;
        }
        const slice = this.file.slice(this.offset, this.offset + STREAM_CHUNK);
        const bytes = new Uint8Array(await slice.arrayBuffer());
        this.offset += bytes.length;
        const eof = this.offset >= this.file.size;
        let chunk = this.decoder.decode(bytes, { stream: !eof });
        if (this.firstChunk) {
          chunk = chunk.replace(/^\uFEFF/, '');
          this.firstChunk = false;
        }
        this.buffer += chunk;
        const parts = this.buffer.split('\n');
        if (eof) {
          this.done = true;
          if (parts.length && parts[parts.length - 1] === '' && this.size > 0) parts.pop();
          this.lines = parts;
          this.buffer = '';
        } else {
          this.buffer = parts.pop();
          this.lines = parts;
        }
      } else {
        this.done = true;
        this.offset = this.size;
        if (!this.text.length) return null;
        this.lines = this.text.split('\n');
      }
    }
    if (this.cursor >= this.lines.length) return null;
    this.lineNo++;
    return { line: this.lineNo, raw: this.lines[this.cursor++] };
  }
}

function normalizeStreamLine(raw, format, mode, options) {
  const line = options.ignoreLineEndings !== false ? raw.replace(/\r$/, '') : raw;
  if (format === 'jsonl' && mode === 'semantic') {
    if (!line.trim()) return { key: '__empty__', display: '（空行）', raw: line };
    try {
      const canon = formatCanonicalJson(parseJsonLossless(line), false);
      return { key: canon, display: canon, raw: line };
    } catch {
      return { key: '__err__' + line, display: line, raw: line };
    }
  }
  let key = line;
  if (options.ignoreWhitespace) key = key.trim();
  if (options.ignoreCase) key = key.toLowerCase();
  return { key, display: line, raw: line };
}

async function compareStreaming(data) {
  const { leftSource, rightSource, format, options = {} } = data;
  const mode = options.mode || (format === 'jsonl' ? 'semantic' : 'raw');
  const readerA = new LineReader(leftSource);
  const readerB = new LineReader(rightSource);
  const totalBytes = Math.max(1, readerA.size + readerB.size);

  const rows = [];
  const hunks = [];
  let equalLines = 0;
  let addedLines = 0;
  let removedLines = 0;
  let modifiedLines = 0;
  let exactIdentical = true;
  let truncatedRows = false;
  let lastReport = performance.now();

  while (true) {
    if (cancelled) return postMessage({ type: 'cancelled', id: data.id });
    const a = await readerA.nextLine();
    const b = await readerB.nextLine();
    if (!a && !b) break;

    if (a && b) {
      if (a.raw !== b.raw) exactIdentical = false;
      const normA = normalizeStreamLine(a.raw, format, mode, options);
      const normB = normalizeStreamLine(b.raw, format, mode, options);
      if (normA.key === normB.key) {
        equalLines++;
      } else {
        modifiedLines++;
        if (rows.length < MAX_STREAM_DIFF_ROWS) {
          hunks.push({ start: rows.length, end: rows.length });
          rows.push({
            type: 'modify',
            leftLine: a.line,
            rightLine: b.line,
            left: clipLine(normA.display),
            right: clipLine(normB.display)
          });
        } else {
          truncatedRows = true;
        }
      }
    } else if (a) {
      exactIdentical = false;
      removedLines++;
      if (rows.length < MAX_STREAM_DIFF_ROWS) {
        hunks.push({ start: rows.length, end: rows.length });
        rows.push({
          type: 'delete',
          leftLine: a.line,
          rightLine: null,
          left: clipLine(a.raw.replace(/\r$/, '')),
          right: ''
        });
      } else {
        truncatedRows = true;
      }
    } else {
      exactIdentical = false;
      addedLines++;
      if (rows.length < MAX_STREAM_DIFF_ROWS) {
        hunks.push({ start: rows.length, end: rows.length });
        rows.push({
          type: 'insert',
          leftLine: null,
          rightLine: b.line,
          left: '',
          right: clipLine(b.raw.replace(/\r$/, ''))
        });
      } else {
        truncatedRows = true;
      }
    }

    const now = performance.now();
    if (now - lastReport > 140) {
      lastReport = now;
      const fraction = Math.min(0.99, (readerA.offset + readerB.offset) / totalBytes);
      postMessage({
        type: 'progress',
        id: data.id,
        fraction,
        linesChecked: Math.max(readerA.lineNo, readerB.lineNo),
        diffCount: addedLines + removedLines + modifiedLines
      });
    }
  }

  const consistent = addedLines === 0 && removedLines === 0 && modifiedLines === 0;
  postMessage({
    type: 'done',
    id: data.id,
    result: {
      streaming: true,
      truncatedRows,
      maxStreamRows: MAX_STREAM_DIFF_ROWS,
      format,
      mode,
      exactIdentical,
      consistent,
      lineEndingOnly: consistent && !exactIdentical && format !== 'jsonl',
      formatOnly: consistent && !exactIdentical && format === 'jsonl',
      rows,
      hunks,
      stats: {
        totalRows: rows.length,
        leftLines: readerA.lineNo,
        rightLines: readerB.lineNo,
        equalLines,
        addedLines,
        removedLines,
        modifiedLines,
        hunkCount: hunks.length
      },
      jsonPathDiffs: [],
      jsonPathDiffTotal: 0
    }
  });
}

self.onmessage = async ({ data }) => {
  if (data.type === 'cancel') {
    cancelled = true;
    return;
  }
  cancelled = false;
  try {
    if (data.type === 'compare') {
      const result = compareContents(data.leftText, data.rightText, data.format, data.options);
      if (cancelled) return postMessage({ type: 'cancelled', id: data.id });
      if (result.error) return postMessage({ type: 'error', id: data.id, message: result.error });
      postMessage({ type: 'done', id: data.id, result });
      return;
    }
    if (data.type === 'compareFiles') {
      await compareStreaming(data);
    }
  } catch (error) {
    postMessage({ type: 'error', id: data.id, message: error.message || '对比失败' });
  }
};
