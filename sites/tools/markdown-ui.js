// Markdown 预览工具控制器：支持粘贴、拖入文件、分栏/编辑/预览切换、目录大纲、
// 基于行号锚点的双向同步滚动、HTML/KaTeX 公式/按需 Mermaid 图表渲染、外链图片隐私开关、全屏与打印/导出 HTML。
import { openLarge } from './large.js?v=6';
import { hydrateMermaid, parseMarkdown, renderMarkdown, warmMermaid } from './markdown-core.js?v=6';
import { countTextStats } from './search-core.js?v=4';
import { attachEditorSearch } from './search-ui.js?v=4';

const PROGRESSIVE_CHAR_THRESHOLD = 350000;
const BLOCK_BATCH = 240;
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
  const extImagesBox = find('.md-ext-images');
  const fullscreenBtn = find('.md-fullscreen');
  const printBtn = find('.md-print');
  const statsEl = find('.stats');

  let previous = null;
  let viewMode = 'split';
  let renderTimer = null;
  let statsTimer = null;
  let progressiveDoc = null;
  let renderedBlocks = 0;
  let hasContentRendered = false;
  let scrollingSource = null;
  let scrollUnlockTimer = null;
  let renderToken = 0;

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
    for (const btn of panel.querySelectorAll('.copy, .download, .clear, .md-copy-html, .md-export-html, .md-print, .md-to-diff')) {
      btn.disabled = !hasVal;
    }
    undoBtn.disabled = !previous;
  }

  function setFullscreen(active) {
    panel.classList.toggle('is-fullscreen', active);
    document.body.classList.toggle('tool-is-fullscreen', active);
    fullscreenBtn.setAttribute('aria-pressed', String(active));
    fullscreenBtn.textContent = active ? '退出全屏' : '全屏';
  }

  function setViewMode(mode) {
    viewMode = mode;
    workspace.dataset.mode = mode;
    for (const btn of panel.querySelectorAll('[data-md-mode]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mdMode === mode));
    }
    if (mode !== 'edit' && !hasContentRendered && area.value) renderPreviewNow();
  }

  function scrollToPreviewTarget(target) {
    if (!target) return;
    const wrapRect = previewWrap.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const nextTop = previewWrap.scrollTop + (targetRect.top - wrapRect.top) - 12;
    previewWrap.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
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
        scrollToPreviewTarget(target);
      };
      frag.append(btn);
    }
    tocList.replaceChildren(frag);
  }

  function appendNextBatch(limit = BLOCK_BATCH) {
    if (!progressiveDoc || renderedBlocks >= progressiveDoc.blocks.length) {
      previewMore.hidden = true;
      return;
    }
    const end = Math.min(progressiveDoc.blocks.length, renderedBlocks + limit);
    const parts = [];
    for (let i = renderedBlocks; i < end; i++) {
      parts.push(progressiveDoc.blocks[i].html);
    }
    renderedBlocks = end;
    const holder = document.createElement('div');
    holder.innerHTML = parts.join('\n');
    const frag = document.createDocumentFragment();
    while (holder.firstChild) frag.append(holder.firstChild);
    previewBody.append(frag);

    if (progressiveDoc.hasMermaid) {
      hydrateMermaid(previewBody);
    }

    const remaining = progressiveDoc.blocks.length - renderedBlocks;
    if (remaining > 0) {
      previewMore.hidden = false;
      previewMore.querySelector('.md-more-info').textContent =
        '超大文档已渲染 ' + renderedBlocks + ' / ' + progressiveDoc.blocks.length + ' 个内容块（向下滚动自动加载）';
    } else {
      previewMore.hidden = true;
    }
  }

  function ensureLineRendered(targetLine) {
    if (!progressiveDoc) return;
    while (renderedBlocks < progressiveDoc.blocks.length) {
      const last = progressiveDoc.blocks[renderedBlocks - 1];
      if (last && last.lineEnd >= targetLine) break;
      appendNextBatch(BLOCK_BATCH);
    }
  }

  function renderPreviewNow() {
    clearTimeout(renderTimer);
    const token = ++renderToken;
    const src = area.value;
    if (!src.trim()) {
      progressiveDoc = null;
      renderedBlocks = 0;
      hasContentRendered = false;
      previewBody.replaceChildren();
      previewEmpty.hidden = false;
      previewMore.hidden = true;
      renderToc([]);
      return;
    }

    const allowExternalImages = Boolean(extImagesBox?.checked);
    previewEmpty.hidden = true;
    hasContentRendered = true;

    if (src.length > PROGRESSIVE_CHAR_THRESHOLD) {
      progressiveDoc = parseMarkdown(src, { allowExternalImages });
      renderedBlocks = 0;
      previewBody.replaceChildren();
      renderToc(progressiveDoc.headings);
      appendNextBatch(BLOCK_BATCH);
      return;
    }

    progressiveDoc = null;
    renderedBlocks = 0;
    previewMore.hidden = true;
    const result = renderMarkdown(src, { allowExternalImages });
    previewBody.innerHTML = result.html;
    renderToc(result.headings);
    if (result.hasMermaid && token === renderToken) {
      hydrateMermaid(previewBody);
    }
  }

  function scheduleRender() {
    clearTimeout(renderTimer);
    if (viewMode === 'edit') {
      hasContentRendered = false;
      return;
    }
    const len = area.value.length;
    const delay = len < 40000 ? 40 : len < 300000 ? 150 : 320;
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

  // 允许用户在仅预览态或空白处直接粘贴 Markdown 并立即渲染
  panel.addEventListener('paste', event => {
    const active = document.activeElement;
    if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) return;
    const pasted = event.clipboardData?.getData('text/plain');
    if (!pasted) return;
    event.preventDefault();
    update(pasted, '');
    renderPreviewNow();
    previewWrap.scrollTop = 0;
    report(panel, '已粘贴并渲染 Markdown');
  });

  // 预览区交互事件委托：代码复制、Mermaid 源码切换/SVG 下载、页内锚点平滑跳转（防止触发顶层 hashchange 切走工具）
  previewBody.addEventListener('click', async event => {
    const copyBtn = event.target.closest('.md-code-copy');
    if (copyBtn) {
      const card = copyBtn.closest('.md-code-block, .md-mermaid-block');
      const codeEl = card?.querySelector('pre code');
      if (!codeEl) return;
      await copyText(panel, codeEl.textContent || '');
      const old = copyBtn.textContent;
      copyBtn.textContent = '已复制';
      setTimeout(() => { copyBtn.textContent = old; }, 1200);
      return;
    }

    const toggleBtn = event.target.closest('.md-mermaid-toggle');
    if (toggleBtn) {
      const block = toggleBtn.closest('.md-mermaid-block');
      const rawPre = block?.querySelector('.md-mermaid-raw');
      if (!rawPre) return;
      const showRaw = rawPre.hidden;
      rawPre.hidden = !showRaw;
      toggleBtn.setAttribute('aria-pressed', String(showRaw));
      toggleBtn.textContent = showRaw ? '隐藏源码' : '查看源码';
      return;
    }

    const svgDlBtn = event.target.closest('.md-mermaid-svg-dl');
    if (svgDlBtn) {
      const svgEl = svgDlBtn.closest('.md-mermaid-block')?.querySelector('.md-mermaid-stage svg');
      if (!svgEl) return;
      const clone = svgEl.cloneNode(true);
      if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const blob = new Blob([clone.outerHTML], { type: 'image/svg+xml;charset=utf-8' });
      const link = document.createElement('a');
      link.download = (filename.textContent.replace(/\.[^.]+$/, '') || 'mermaid') + '-diagram.svg';
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return;
    }

    const anchor = event.target.closest('a[href^="#"]');
    if (anchor) {
      event.preventDefault();
      const rawHash = anchor.getAttribute('href').slice(1);
      if (!rawHash) return;
      let id = rawHash;
      try { id = decodeURIComponent(rawHash); } catch { /* ignore */ }
      const target = previewBody.querySelector('#' + CSS.escape(id));
      scrollToPreviewTarget(target);
    }
  });

  // 基于源码行号锚点的双向同步滚动（适配高公式块与 Mermaid 大图）
  function getPreviewAnchors() {
    const nodes = previewBody.querySelectorAll('[data-line-start]');
    if (!nodes.length) return [];
    const wrapTop = previewWrap.getBoundingClientRect().top;
    const scrollBase = previewWrap.scrollTop;
    const list = [];
    for (const el of nodes) {
      const lineStart = Number(el.dataset.lineStart);
      const lineEnd = Number(el.dataset.lineEnd) || lineStart;
      if (!lineStart) continue;
      const rect = el.getBoundingClientRect();
      list.push({
        lineStart,
        lineEnd: Math.max(lineStart, lineEnd),
        top: rect.top - wrapTop + scrollBase,
        height: rect.height
      });
    }
    return list;
  }

  function getEditorMetrics() {
    const style = getComputedStyle(area);
    const lineHeight = parseFloat(style.lineHeight) || 24.65;
    const padTop = parseFloat(style.paddingTop) || 0;
    const totalLines = Math.max(1, countTextStats(area.value).lines);
    return { lineHeight, padTop, totalLines };
  }

  area.addEventListener('scroll', () => {
    if (!syncScrollBox?.checked || viewMode !== 'split' || scrollingSource === 'preview') return;
    const maxEditor = area.scrollHeight - area.clientHeight;
    const maxPreview = previewWrap.scrollHeight - previewWrap.clientHeight;
    if (maxEditor <= 0 || maxPreview <= 0) return;

    scrollingSource = 'editor';
    clearTimeout(scrollUnlockTimer);

    if (area.scrollTop <= 2) {
      previewWrap.scrollTop = 0;
    } else if (area.scrollTop >= maxEditor - 4) {
      if (progressiveDoc && renderedBlocks < progressiveDoc.blocks.length) {
        appendNextBatch(progressiveDoc.blocks.length - renderedBlocks);
      }
      previewWrap.scrollTop = previewWrap.scrollHeight;
    } else {
      const anchors = getPreviewAnchors();
      if (anchors.length >= 2) {
        const { lineHeight, padTop, totalLines } = getEditorMetrics();
        const approxEditorHeight = totalLines * lineHeight;
        let currentLine;
        if (Math.abs(area.scrollHeight - approxEditorHeight) > approxEditorHeight * 0.3) {
          currentLine = 1 + (area.scrollTop / maxEditor) * (totalLines - 1);
        } else {
          currentLine = 1 + Math.max(0, area.scrollTop - padTop) / lineHeight;
        }
        let prev = anchors[0];
        let next = anchors[anchors.length - 1];
        for (let i = 0; i < anchors.length; i++) {
          if (anchors[i].lineStart <= currentLine) prev = anchors[i];
          if (anchors[i].lineStart >= currentLine) { next = anchors[i]; break; }
        }
        if (next.lineStart === prev.lineStart) {
          previewWrap.scrollTop = prev.top;
        } else {
          const t = Math.max(0, Math.min(1, (currentLine - prev.lineStart) / (next.lineStart - prev.lineStart)));
          previewWrap.scrollTop = prev.top + t * (next.top - prev.top);
        }
      } else {
        previewWrap.scrollTop = (area.scrollTop / maxEditor) * maxPreview;
      }
    }
    scrollUnlockTimer = setTimeout(() => { scrollingSource = null; }, 80);
  });

  previewWrap.addEventListener('scroll', () => {
    if (progressiveDoc && renderedBlocks < progressiveDoc.blocks.length) {
      if (previewWrap.scrollTop + previewWrap.clientHeight >= previewWrap.scrollHeight - 420) {
        appendNextBatch(BLOCK_BATCH);
      }
    }
    if (!syncScrollBox?.checked || viewMode !== 'split' || scrollingSource === 'editor') return;
    const maxEditor = area.scrollHeight - area.clientHeight;
    const maxPreview = previewWrap.scrollHeight - previewWrap.clientHeight;
    if (maxEditor <= 0 || maxPreview <= 0) return;

    scrollingSource = 'preview';
    clearTimeout(scrollUnlockTimer);

    if (previewWrap.scrollTop <= 2) {
      area.scrollTop = 0;
    } else if (previewWrap.scrollTop >= maxPreview - 4) {
      area.scrollTop = area.scrollHeight;
    } else {
      const anchors = getPreviewAnchors();
      const scrollY = previewWrap.scrollTop;
      if (anchors.length >= 2) {
        let prev = anchors[0];
        let next = anchors[anchors.length - 1];
        for (let i = 0; i < anchors.length; i++) {
          if (anchors[i].top <= scrollY) prev = anchors[i];
          if (anchors[i].top >= scrollY) { next = anchors[i]; break; }
        }
        let targetLine = prev.lineStart;
        if (next.top > prev.top) {
          const t = Math.max(0, Math.min(1, (scrollY - prev.top) / (next.top - prev.top)));
          targetLine = prev.lineStart + t * (next.lineStart - prev.lineStart);
        }
        const { lineHeight, padTop, totalLines } = getEditorMetrics();
        const approxEditorHeight = totalLines * lineHeight;
        if (Math.abs(area.scrollHeight - approxEditorHeight) > approxEditorHeight * 0.3) {
          area.scrollTop = ((targetLine - 1) / Math.max(1, totalLines - 1)) * maxEditor;
        } else {
          area.scrollTop = padTop + Math.max(0, targetLine - 1) * lineHeight;
        }
      } else {
        area.scrollTop = (scrollY / maxPreview) * maxEditor;
      }
    }
    scrollUnlockTimer = setTimeout(() => { scrollingSource = null; }, 80);
  });

  previewMore.querySelector('.md-load-more').onclick = () => appendNextBatch(BLOCK_BATCH);
  previewMore.querySelector('.md-load-all').onclick = () => {
    if (progressiveDoc) appendNextBatch(progressiveDoc.blocks.length - renderedBlocks);
  };

  for (const btn of panel.querySelectorAll('[data-md-mode]')) {
    btn.onclick = () => setViewMode(btn.dataset.mdMode);
  }

  if (extImagesBox) {
    extImagesBox.onchange = () => {
      if (area.value) renderPreviewNow();
    };
  }

  fullscreenBtn.onclick = () => {
    setFullscreen(!panel.classList.contains('is-fullscreen'));
  };

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && panel.classList.contains('is-fullscreen') && !searchCtrl.isOpen()) {
      event.preventDefault();
      setFullscreen(false);
    }
  });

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

  async function ensureFullyRenderedSnapshot() {
    if (!hasContentRendered) renderPreviewNow();
    if (progressiveDoc && renderedBlocks < progressiveDoc.blocks.length) {
      appendNextBatch(progressiveDoc.blocks.length - renderedBlocks);
    }
    await hydrateMermaid(previewBody);
    const clone = previewBody.cloneNode(true);
    for (const el of clone.querySelectorAll('.md-code-actions')) el.remove();
    return clone.innerHTML;
  }

  find('.md-copy-html').onclick = async () => {
    const html = await ensureFullyRenderedSnapshot();
    await copyText(panel, html);
  };

  find('.md-export-html').onclick = async () => {
    const bodyHtml = await ensureFullyRenderedSnapshot();
    const title = (filename.textContent.replace(/\.[^.]+$/, '') || 'Markdown 预览');
    const html = '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<title>' + title.replace(/[<&>"]/g, '') + '</title>\n' +
      '<style>' +
      'body{max-width:880px;margin:32px auto;padding:0 20px 48px;font:15px/1.75 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:#19352b;background:#fff}' +
      'h1,h2,h3,h4,h5,h6{color:#173b30;line-height:1.35;margin:1.35em 0 .6em}h1{border-bottom:1px solid #dce4dc;padding-bottom:.3em}h2{border-bottom:1px solid #ebf0eb;padding-bottom:.25em}' +
      'a{color:#1a664b}code,pre{font-family:ui-monospace,"SFMono-Regular",Consolas,monospace}' +
      'code{background:#eff4ef;padding:.15em .4em;border-radius:5px;font-size:.88em}' +
      '.md-code-block,.md-mermaid-block{border:1px solid #dce4dc;border-radius:10px;overflow:hidden;margin:0 0 1.1em;background:#f6f9f5}' +
      '.md-code-head{padding:5px 12px;background:#edf3ee;border-bottom:1px solid #dce4dc;font-size:12px;color:#5c7066}' +
      '.md-code-block pre{margin:0;padding:13px 15px;overflow:auto;font-size:13.5px}.md-code-block pre code{background:none;padding:0}' +
      '.md-mermaid-stage{background:#fff;padding:16px;display:flex;justify-content:center;overflow-x:auto}.md-mermaid-stage svg{max-width:100%;height:auto}' +
      'table{border-collapse:collapse;width:100%;margin:0 0 1.1em}th,td{border:1px solid #dce4dc;padding:8px 12px;text-align:left}th{background:#f4f7f3}' +
      'blockquote{margin:0 0 1em;padding:6px 16px;border-left:4px solid #4c8669;background:#f7faf7;color:#3d594d}' +
      'details{margin:0 0 1em;border:1px solid #dce4dc;border-radius:10px;padding:8px 14px;background:#fafcfa}summary{cursor:pointer;font-weight:650}' +
      'mark{background:#fff1a8;padding:.08em .3em;border-radius:4px}kbd{padding:1px 6px;border:1px solid #cbd6cd;border-bottom-width:2px;border-radius:5px;background:#f8faf8;font-size:.84em}' +
      '.md-alert{margin:0 0 1em;padding:10px 14px;border-radius:10px;border-left:4px solid #3c7d61;background:#f3f9f5}.md-alert-title{font-weight:700;margin-bottom:4px}' +
      '.md-frontmatter{margin:0 0 1.2em;padding:10px 14px;background:#f5f8f4;border:1px solid #dce4dc;border-radius:10px;font-size:13px}.md-fm-grid{display:flex;flex-wrap:wrap;gap:8px 18px;margin:0}.md-fm-item{display:flex;gap:6px}.md-fm-item dt{font-weight:650;color:#5c7066}.md-fm-item dd{margin:0}' +
      '.katex-mathml{position:absolute;clip:rect(1px,1px,1px,1px);padding:0;border:0;height:1px;width:1px;overflow:hidden}.katex-display{display:block;margin:1em 0;text-align:center;overflow-x:auto}' +
      '.hljs-comment{color:#6b8075;font-style:italic}.hljs-keyword{color:#176044;font-weight:600}.hljs-string{color:#9a4722}.hljs-number,.hljs-literal{color:#1c637d}.hljs-title{color:#1e4f78;font-weight:600}' +
      '</style>\n</head>\n<body>\n' + bodyHtml + '\n</body>\n</html>\n';
    const link = document.createElement('a');
    link.download = (title || 'preview') + '.html';
    link.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    report(panel, '已导出 HTML 文件');
  };

  printBtn.onclick = async () => {
    await ensureFullyRenderedSnapshot();
    window.print();
  };

  find('.md-to-diff').onclick = () => {
    setFullscreen(false);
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
      setFullscreen(false);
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
      previewWrap.scrollTop = 0;
      area.scrollTop = 0;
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

  return {
    exitFullscreen: () => setFullscreen(false),
    onActivate: () => warmMermaid()
  };
}
