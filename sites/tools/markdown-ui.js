// Markdown 预览工具控制器：支持粘贴、拖入文件、分栏/编辑/预览切换、目录跳转、同步滚动、渐进渲染大文档与搜索替换。
import { openLarge } from './large.js?v=2';
import { parseMarkdown, renderBlock, renderFootnotes } from './markdown-core.js?v=2';
import { countTextStats } from './search-core.js?v=2';
import { attachEditorSearch } from './search-ui.js?v=2';

const BLOCK_BATCH = 160;
const LARGE_LIMIT = 20 * 1024 * 1024;

export function initMarkdownPanel({ panel, copyText, report, sendToDiff }) {
  const find = sel => panel.querySelector(sel);
  const area = find('textarea');
  const fileInput = find('input[type=file]');
  const filename = find('.filename');
  const undoBtn = find('.undo');
  const forceLarge = find('.force-large');
  const previewWrap = find('.md-preview-pane');
  const previewBody = find('.md-preview');
  const previewEmpty = find('.md-preview-empty');
  const previewMore = find('.md-preview-more');
  const workspace = find('.md-workspace');
  const tocBtn = find('.md-toc-toggle');
  const tocPanel = find('.md-toc');
  const tocList = find('.md-toc-list');
  const syncScrollBox = find('.md-sync-scroll');
  const statsEl = find('.stats');

  let previous = null;
  let viewMode = 'split';
  let renderTimer = null;
  let statsTimer = null;
  let parsedDoc = null;
  let renderedBlocks = 0;
  let scrollingSource = null;
  let scrollUnlockTimer = null;

  const searchCtrl = attachEditorSearch({
    container: panel,
    textarea: area,
    mountBefore: workspace,
    toggleButton: find('.md-search-btn'),
    allowReplace: true,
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

  function updateButtons() {
    const hasVal = Boolean(area.value);
    for (const btn of panel.querySelectorAll('.copy, .download, .clear, .md-copy-html, .md-export-html, .md-to-diff')) {
      btn.disabled = !hasVal;
    }
    undoBtn.disabled = !previous;
  }

  function setViewMode(mode) {
    viewMode = mode;
    workspace.dataset.mode = mode;
    for (const btn of panel.querySelectorAll('[data-md-mode]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mdMode === mode));
    }
    if (mode !== 'edit' && !parsedDoc && area.value) renderPreviewNow();
  }

  function renderToc(headings) {
    tocList.replaceChildren();
    if (!headings.length) {
      tocBtn.disabled = true;
      tocPanel.hidden = true;
      tocBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    tocBtn.disabled = false;
    const frag = document.createDocumentFragment();
    for (const h of headings) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'md-toc-item level-' + h.level;
      btn.textContent = h.text || '(无标题)';
      btn.onclick = () => {
        ensureLineRendered(h.line);
        const target = previewBody.querySelector('#' + CSS.escape(h.id));
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
      frag.append(btn);
    }
    tocList.replaceChildren(frag);
  }

  function appendNextBatch(limit = BLOCK_BATCH) {
    if (!parsedDoc || renderedBlocks >= parsedDoc.blocks.length) {
      previewMore.hidden = true;
      return;
    }
    const end = Math.min(parsedDoc.blocks.length, renderedBlocks + limit);
    const parts = [];
    for (let i = renderedBlocks; i < end; i++) {
      parts.push(renderBlock(parsedDoc.blocks[i], parsedDoc));
    }
    renderedBlocks = end;
    if (renderedBlocks === parsedDoc.blocks.length) {
      const fnHtml = renderFootnotes(parsedDoc);
      if (fnHtml) parts.push(fnHtml);
    }
    const holder = document.createElement('div');
    holder.innerHTML = parts.join('\n');
    const frag = document.createDocumentFragment();
    while (holder.firstChild) frag.append(holder.firstChild);
    previewBody.append(frag);

    const remaining = parsedDoc.blocks.length - renderedBlocks;
    if (remaining > 0) {
      previewMore.hidden = false;
      previewMore.querySelector('.md-more-info').textContent =
        '已渲染 ' + renderedBlocks + ' / ' + parsedDoc.blocks.length + ' 个内容块（滚动自动加载）';
    } else {
      previewMore.hidden = true;
    }
  }

  function ensureLineRendered(targetLine) {
    if (!parsedDoc) return;
    while (renderedBlocks < parsedDoc.blocks.length) {
      const last = parsedDoc.blocks[renderedBlocks - 1];
      if (last && last.lineEnd >= targetLine) break;
      appendNextBatch(BLOCK_BATCH);
    }
  }

  function renderPreviewNow() {
    clearTimeout(renderTimer);
    const src = area.value;
    if (!src.trim()) {
      parsedDoc = null;
      renderedBlocks = 0;
      previewBody.replaceChildren();
      previewEmpty.hidden = false;
      previewMore.hidden = true;
      renderToc([]);
      return;
    }
    previewEmpty.hidden = true;
    parsedDoc = parseMarkdown(src);
    renderedBlocks = 0;
    previewBody.replaceChildren();
    renderToc(parsedDoc.headings);
    appendNextBatch(BLOCK_BATCH);
  }

  function scheduleRender() {
    clearTimeout(renderTimer);
    if (viewMode === 'edit') {
      parsedDoc = null;
      return;
    }
    const len = area.value.length;
    const delay = len < 30000 ? 30 : len < 300000 ? 140 : 320;
    renderTimer = setTimeout(renderPreviewNow, delay);
  }

  function refresh() {
    updateButtons();
    scheduleStats();
    scheduleRender();
    report(panel, '');
  }

  function update(value, name = filename.textContent) {
    previous = { value: area.value, name: filename.textContent };
    area.value = value;
    filename.textContent = name;
    searchCtrl.notifyContentChanged();
    refresh();
  }

  area.oninput = () => {
    previous = null;
    searchCtrl.notifyContentChanged();
    refresh();
  };

  // 允许用户在仅预览态或空白处直接粘贴 Markdown 并立即预览
  panel.addEventListener('paste', event => {
    const active = document.activeElement;
    if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) return;
    const pasted = event.clipboardData?.getData('text/plain');
    if (!pasted) return;
    event.preventDefault();
    update(pasted, '');
    renderPreviewNow();
    report(panel, '已粘贴并渲染 Markdown');
  });

  // 预览区事件委托：代码块复制与站内标题锚点平滑滚动
  previewBody.addEventListener('click', async event => {
    const copyBtn = event.target.closest('.md-code-copy');
    if (copyBtn) {
      const codeEl = copyBtn.closest('.md-code-block')?.querySelector('pre code');
      if (!codeEl) return;
      await copyText(panel, codeEl.textContent || '');
      const old = copyBtn.textContent;
      copyBtn.textContent = '已复制';
      setTimeout(() => { copyBtn.textContent = old; }, 1200);
      return;
    }
    const link = event.target.closest('a[href^="#"]');
    if (link) {
      const id = link.getAttribute('href').slice(1);
      const target = previewBody.querySelector('#' + CSS.escape(id));
      if (target) {
        event.preventDefault();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  });

  // 预览区滚动：自动加载更多块 + 双向同步滚动
  previewWrap.addEventListener('scroll', () => {
    if (parsedDoc && renderedBlocks < parsedDoc.blocks.length) {
      if (previewWrap.scrollTop + previewWrap.clientHeight >= previewWrap.scrollHeight - 400) {
        appendNextBatch(BLOCK_BATCH);
      }
    }
    if (!syncScrollBox?.checked || viewMode !== 'split' || scrollingSource === 'editor') return;
    scrollingSource = 'preview';
    clearTimeout(scrollUnlockTimer);
    const maxPreview = Math.max(1, previewWrap.scrollHeight - previewWrap.clientHeight);
    const ratio = previewWrap.scrollTop / maxPreview;
    const maxEditor = Math.max(0, area.scrollHeight - area.clientHeight);
    area.scrollTop = ratio * maxEditor;
    scrollUnlockTimer = setTimeout(() => { scrollingSource = null; }, 80);
  });

  area.addEventListener('scroll', () => {
    if (!syncScrollBox?.checked || viewMode !== 'split' || scrollingSource === 'preview') return;
    scrollingSource = 'editor';
    clearTimeout(scrollUnlockTimer);
    const maxEditor = Math.max(1, area.scrollHeight - area.clientHeight);
    const ratio = area.scrollTop / maxEditor;
    if (parsedDoc && renderedBlocks < parsedDoc.blocks.length) {
      const targetBlock = Math.ceil(ratio * parsedDoc.blocks.length);
      if (targetBlock > renderedBlocks) appendNextBatch(targetBlock - renderedBlocks + 20);
    }
    const maxPreview = Math.max(0, previewWrap.scrollHeight - previewWrap.clientHeight);
    previewWrap.scrollTop = ratio * maxPreview;
    scrollUnlockTimer = setTimeout(() => { scrollingSource = null; }, 80);
  });

  previewMore.querySelector('.md-load-more').onclick = () => appendNextBatch(BLOCK_BATCH);
  previewMore.querySelector('.md-load-all').onclick = () => {
    if (parsedDoc) appendNextBatch(parsedDoc.blocks.length - renderedBlocks);
  };

  for (const btn of panel.querySelectorAll('[data-md-mode]')) {
    btn.onclick = () => setViewMode(btn.dataset.mdMode);
  }

  tocBtn.onclick = () => {
    const show = tocPanel.hidden;
    tocPanel.hidden = !show;
    tocBtn.setAttribute('aria-expanded', String(show));
  };

  undoBtn.onclick = () => {
    if (!previous) return;
    area.value = previous.value;
    filename.textContent = previous.name;
    previous = null;
    searchCtrl.notifyContentChanged();
    refresh();
  };

  find('.clear').onclick = () => update('', '');
  find('.copy').onclick = () => copyText(panel, area.value);

  find('.download').onclick = () => {
    const link = document.createElement('a');
    const stem = filename.textContent.replace(/\.[^.]+$/, '');
    link.download = (stem || 'document') + '.md';
    link.href = URL.createObjectURL(new Blob([area.value], { type: 'text/markdown;charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  function getFullHtml() {
    const doc = parseMarkdown(area.value);
    const parts = doc.blocks.map(b => renderBlock(b, doc));
    const fn = renderFootnotes(doc);
    if (fn) parts.push(fn);
    return parts.join('\n');
  }

  find('.md-copy-html').onclick = () => copyText(panel, getFullHtml());

  find('.md-export-html').onclick = () => {
    const title = (filename.textContent.replace(/\.[^.]+$/, '') || 'Markdown 预览');
    const html = '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<title>' + title.replace(/[<&>"]/g, '') + '</title>\n' +
      '<style>body{max-width:860px;margin:32px auto;padding:0 20px;font:15px/1.75 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:#173b30;background:#fff}' +
      'pre{background:#f4f7f3;padding:14px;border-radius:10px;overflow:auto}code{font-family:ui-monospace,Consolas,monospace}' +
      'table{border-collapse:collapse;width:100%}th,td{border:1px solid #dce4dc;padding:8px 10px}blockquote{margin:16px 0;padding:4px 16px;border-left:4px solid #205441;color:#476355}' +
      '.md-code-head{display:none}</style>\n</head>\n<body>\n' + getFullHtml() + '\n</body>\n</html>\n';
    const link = document.createElement('a');
    link.download = (title || 'preview') + '.html';
    link.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    report(panel, '已导出 HTML 文件');
  };

  find('.md-to-diff').onclick = () => {
    sendToDiff({ format: 'markdown', content: area.value, filename: filename.textContent });
  };

  // 文件打开与拖拽导入
  const reader = new FileReader();
  reader.onerror = () => report(panel, '无法读取文件 · ' + reader.error.message, true);
  function openFiles(files) {
    reader.abort();
    if (files.length !== 1) return report(panel, '请一次选择一个文件。', true);
    const file = files[0];
    const dot = file.name.lastIndexOf('.');
    const suffix = dot >= 0 ? file.name.slice(dot).toLowerCase() : '';
    if (!['.md', '.markdown', '.txt', '.mdx'].includes(suffix)) {
      return report(panel, '仅支持 .md、.markdown 和 .txt 文件。', true);
    }
    if (!file.size) return report(panel, '文件为空，已保留原内容。', true);
    if (file.size > LARGE_LIMIT || forceLarge.checked) {
      report(panel, '');
      openLarge(panel, file, 'markdown');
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
      update(source, file.name);
      renderPreviewNow();
      report(panel, '已载入 ' + file.name);
    };
    reader.readAsArrayBuffer(file);
  }

  find('.open').onclick = () => fileInput.click();
  fileInput.onchange = () => {
    if (fileInput.files.length) openFiles(fileInput.files);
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

  setViewMode('split');
  refresh();
}
