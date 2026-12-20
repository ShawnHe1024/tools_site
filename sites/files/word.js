// 隔离 DOCX 样式和外部资源。由浏览器打印引擎分页，保留可选文字。
export async function previewWord(file, container, signal) {
  const { renderAsync } = await import('./vendor/word.js');
  signal.throwIfAborted();
  const frame = document.createElement('iframe');
  frame.title = 'Word 文档预览';
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.srcdoc = `<!doctype html><html lang="zh-CN"><head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
    </head><body></body></html>`;
  await new Promise(resolve => {
    frame.onload = resolve;
    container.replaceChildren(frame);
  });
  signal.throwIfAborted();
  const doc = frame.contentDocument;
  try {
    await renderAsync(file, doc.body, doc.head, {
      renderAltChunks: false,
      useBase64URL: true, hideWrapperOnPrint: true
    });
  } catch (error) {
    throw new Error('无法读取 Word 文档。请确认文件是完整、未加密的 DOCX。', { cause: error });
  }
  signal.throwIfAborted();
  doc.title = file.name.replace(/\.docx$/i, '');
  for (const link of doc.querySelectorAll('a')) link.removeAttribute('href');
  const pages = doc.querySelectorAll('section.docx');
  if (!pages.length) throw new Error('没有可供打印的页面。');
  const css = doc.createElement('style');
  const sizes = [...pages].map((page, i) => {
    const { width, minHeight } = page.style;
    return width && minHeight ? `@page sheet${i} { size: ${width} ${minHeight}; margin: 0; }
      section.docx:nth-of-type(${i + 1}) { page: sheet${i}; }` : '';
  });
  css.textContent = `body { margin: 0; }
    @media screen {
      body .docx-wrapper { background: #eff2ee; padding: 16px; align-items: safe center; }
      .docx-wrapper > section.docx { flex-shrink: 0; box-shadow: 0 2px 8px #0001; }
    }
    @media print {
      body { zoom: 1 !important; }
      @page { margin: 0; }
      ${sizes.join('\n')}
      section.docx { overflow: visible; print-color-adjust: exact; }
      section.docx + section.docx { break-before: page; }
      img, tr { break-inside: avoid; }
    }`;
  doc.head.append(css);
  // 将中文字体放在原字体之后，减少打印时部分汉字被映射为同形部首的情况。
  const spans = [...doc.querySelectorAll('section.docx span')].filter(el => /\p{Script=Han}/u.test(el.textContent));
  const fonts = spans.map(el => frame.contentWindow.getComputedStyle(el).fontFamily);
  spans.forEach((el, i) => { el.style.fontFamily = fonts[i] + ', "STHeiti", "Arial Unicode MS"'; });
  await Promise.all([...doc.images].map(image => image.decode()));
  await doc.fonts.ready;
  signal.throwIfAborted();
  const width = Math.max(...Array.from(pages, p => p.offsetWidth));
  const fit = () => doc.body.style.zoom = Math.min(1, frame.clientWidth / (width + 36));
  frame.contentWindow.onbeforeprint = () => doc.body.style.zoom = 1;
  frame.contentWindow.onafterprint = fit;
  frame.contentWindow.onresize = fit;
  fit();
  return frame;
}
