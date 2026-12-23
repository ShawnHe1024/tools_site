import { processImage, joinImages, imagesToPdf } from './images.js';
import { compressVideo, memoryLimit } from './video.js?v=4';
import { readMetadata, showMetadata, editedFields, skipReason, writeBatch } from './metadata.js?v=4';
import {
  clearImageEditors,
  resetToolEditorDefaults,
  showImageEditors,
  refreshImageEditorFormat,
  executeRotate,
  executeWatermark,
  executeDewatermark,
  bindImageEditorEvents
} from './image-editor-ui.js?v=7';

if (location.origin === 'http://tools.hexiangup.com') location.replace(location.href.replace(/^http:/, 'https:'));

const $ = id => document.getElementById(id);
const photo = 'jpg,jpeg,png,webp,avif';
const tools = {
  'word-pdf': {
    types: 'docx', limit: 30, action: '生成预览',
    intro: '在浏览器中排版 Word 文档，预览后另存为 PDF。',
    hint: '在打印窗口选择「另存为 PDF」。复杂表格、字体和分页可能与 Word 有差异，请先核对预览。'
  },
  'pdf-word': {
    types: 'pdf', limit: 100, action: '生成 Word',
    intro: '将 PDF 转为 DOCX，选择提取文字或按页保留版面。'
  },
  'pdf-images': {
    types: 'pdf', limit: 100, action: '提取图片',
    intro: '提取 PDF 中的内嵌图片或按页转为图片，支持全部提取、指定单页或页码范围。'
  },
  image: {
    types: photo, limit: 50, action: '压缩图片',
    intro: '调整画质和长边尺寸，导出更小的静态图片。',
    hint: '按原比例缩小，不放大。PNG 无损输出时，缩小尺寸通常更有效。'
  },
  video: {
    types: 'mp4,m4v,mov,webm,mkv', action: '压缩视频',
    intro: '按原比例缩小画面，导出 H.264 视频和 AAC 音频的 MP4 文件。',
    hint: '超过 500 MiB 自动分块写入本地文件。请用桌面 Chrome 或 Edge，保留磁盘空间，处理期间不要切换工具或关闭页面。字幕等附加轨道可能丢失。'
  },
  pdf: {
    types: 'pdf', limit: 100, action: '压缩 PDF',
    intro: '降低 PDF 中的图像分辨率和质量。重新保存会使数字签名失效。'
  },
  metadata: {
    types: '', multi: true, action: '写入元信息',
    intro: '拖入图片、视频或文档，自动提取元信息。多选可统一写入或清除，打包下载 ZIP。',
    hint: '其他格式仅提取文件名、类型、大小和修改时间。导出的 JSON 包含原始信息，分享前请检查。'
  },
  rotate: {
    types: photo, limit: 100, multi: true, action: '导出旋转图片',
    intro: '支持 90° 左/右转、180°、水平/垂直镜像翻转，以及 ±45° 自由角度倾斜纠偏。可单张实时预览或多图批量处理。',
    hint: '自由角度微调默认自动计算最大内接矩形裁掉空白角；如需保留完整四角可切换边角处理方式。'
  },
  join: {
    types: photo, limit: 100, multi: true, action: '拼接图片',
    intro: '按列表顺序纵向拼长图，或横向并排。可调整顺序和留白。',
    hint: '至少选择两张图。按最宽或最高的图片等比缩放，间距和透明区域填充白色。'
  },
  crop: {
    types: photo, limit: 50, action: '裁剪图片',
    intro: '在原图上拖出选区，也可以直接输入裁剪位置和尺寸。',
    hint: '位置从左上角算起，单位为原图像素。支持鼠标和触屏拖选。'
  },
  watermark: {
    types: photo, limit: 100, multi: true, action: '导出水印图片',
    intro: '为一张或多张图片添加满屏斜向防盗用文字水印，或可自由拖动定位的角落文字 / 透明 Logo 水印。',
    hint: '字号与 Logo 大小按原图尺寸等比自适应，不同分辨率的图片批量处理也能保持一致比例。'
  },
  dewatermark: {
    types: photo, limit: 50, action: '去除水印',
    intro: '支持「涂抹 / 框选消除」角落 Logo、日期与文字贴纸，或使用「文档浅色底纹去除」清理白底/浅底文档的满屏浅色平铺水印。',
    hint: '局部涂抹建议完整覆盖文字抗锯齿边缘，处理后可直接在画布上继续精修或按住对比原图；复杂彩色纹理上的大面积半透明水印仅作近似纹理修补。'
  },
  'images-pdf': {
    types: photo, limit: 100, multi: true, action: '生成 PDF',
    intro: '将一张或多张图片合并到一个 PDF，每张图片独占一页。',
    hint: '使用上下箭头调整页序。按原比例居中，透明区域填白，图片以高质量 JPEG 嵌入。'
  }
};

let active, tool, job, pdfImagesMod;
const items = [];
const controls = ['x', 'y', 'w', 'h'].map($);
const drop = $('drop');
const input = $('input');
const bar = document.querySelector('progress');
const links = document.querySelectorAll('nav a');
const pdfPreview = {
  session: null,
  observer: null,
  visible: new Set(),
  rendered: new Map(),
  pumping: false,
  lastClicked: null,
  dialogPage: 0,
  dialogUrl: '',
  dialogAbort: null
};

function size(n) {
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GiB';
  if (n < 1024) return n + ' B';
  return n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(2) + ' MiB';
}

function duration(seconds) {
  const n = Math.floor(seconds);
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
}

function message(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}

function clearResult() {
  if ($('download').href) URL.revokeObjectURL($('download').href);
  for (const link of $('preview').querySelectorAll('a[href^="blob:"]')) {
    URL.revokeObjectURL(link.href);
  }
  $('download').removeAttribute('href');
  $('preview').replaceChildren();
  $('print').onclick = null;
  $('result').hidden = true;
  $('skipped').hidden = true;
  $('skipped').querySelector('p').textContent = '';
  message('');
}

function cleanupDialogPreview() {
  pdfPreview.dialogAbort?.abort();
  pdfPreview.dialogAbort = null;
  if (pdfPreview.dialogUrl) {
    URL.revokeObjectURL(pdfPreview.dialogUrl);
    pdfPreview.dialogUrl = '';
  }
  $('dialogImage').removeAttribute('src');
  $('dialogImage').hidden = true;
  pdfPreview.dialogPage = 0;
}

function closePageDialog() {
  if ($('pageDialog').open) $('pageDialog').close();
  cleanupDialogPreview();
}

function destroyPdfPreview() {
  closePageDialog();
  pdfPreview.observer?.disconnect();
  pdfPreview.observer = null;
  pdfPreview.visible.clear();
  for (const { url } of pdfPreview.rendered.values()) {
    if (url) URL.revokeObjectURL(url);
  }
  pdfPreview.rendered.clear();
  pdfPreview.lastClicked = null;
  pdfPreview.session = null;
  if (items[0]?.preview) {
    items[0].preview.destroy();
    items[0].preview = null;
  }
  $('pdfPages').replaceChildren();
  $('pdfPreviewPanel').hidden = true;
}

function syncPdfPageSelectionUI() {
  if (active !== 'pdf-images' || !items[0]?.pages || !pdfImagesMod) return;
  const total = items[0].pages;
  const scope = $('pageScope').value;
  const info = pdfImagesMod.inspectPageSelection(scope, $('pageRange').value, total);
  const summaryEl = $('pdfPageSummary');
  summaryEl.classList.toggle('error', scope === 'custom' && !info.empty && !info.valid);

  if (scope !== 'custom') {
    summaryEl.textContent = '共 ' + total + ' 页 · 当前提取全部页面（点击下方缩略图可直接点选页面，Shift+点击可连选范围）';
  } else if (info.empty) {
    summaryEl.textContent = '共 ' + total + ' 页 · 请点击下方页面勾选，或在「页码范围」输入如 2 或 1, 3-5';
  } else if (!info.valid) {
    summaryEl.textContent = '共 ' + total + ' 页 · ' + info.error;
  } else {
    summaryEl.textContent = '共 ' + total + ' 页 · 已选 ' + info.pages.size + ' 页（第 ' +
      pdfImagesMod.formatPageSelection(info.pages) + ' 页）';
  }

  $('selectAllPages').classList.toggle('active-pill', scope !== 'custom');
  $('clearPages').disabled = scope === 'custom' && info.empty;

  for (const card of $('pdfPages').children) {
    const p = Number(card.dataset.page);
    const selected = info.pages.has(p);
    card.classList.toggle('is-all', scope !== 'custom');
    card.classList.toggle('is-selected', scope === 'custom' && selected);
    card.classList.toggle('is-unselected', scope === 'custom' && !selected);
    card.setAttribute('aria-pressed', String(selected));
    const badge = card.querySelector('.pdf-page-check');
    if (badge) badge.textContent = scope !== 'custom' ? '全部' : selected ? '✓ 已选' : '点选';
  }

  if (pdfPreview.dialogPage) {
    const p = pdfPreview.dialogPage;
    const selected = info.pages.has(p);
    const btn = $('dialogToggleSelect');
    btn.classList.toggle('is-selected', scope === 'custom' && selected);
    btn.textContent = scope !== 'custom'
      ? '仅选此页'
      : selected ? '✓ 已选此页' : '+ 选择此页';
  }
}

function togglePdfPage(pageNum, shiftKey = false) {
  if (!items[0]?.pages || !pdfImagesMod) return;
  const total = items[0].pages;
  if ($('pageScope').value !== 'custom') {
    $('pageScope').value = 'custom';
    const next = new Set();
    if (shiftKey && pdfPreview.lastClicked) {
      const a = Math.min(pdfPreview.lastClicked, pageNum);
      const b = Math.max(pdfPreview.lastClicked, pageNum);
      for (let p = a; p <= b; p++) next.add(p);
    } else {
      next.add(pageNum);
    }
    pdfPreview.lastClicked = pageNum;
    $('pageRange').value = pdfImagesMod.formatPageSelection(next);
  } else {
    const current = pdfImagesMod.inspectPageSelection('custom', $('pageRange').value, total).pages;
    if (shiftKey && pdfPreview.lastClicked) {
      const a = Math.min(pdfPreview.lastClicked, pageNum);
      const b = Math.max(pdfPreview.lastClicked, pageNum);
      for (let p = a; p <= b; p++) current.add(p);
    } else if (current.has(pageNum)) {
      current.delete(pageNum);
    } else {
      current.add(pageNum);
    }
    pdfPreview.lastClicked = pageNum;
    $('pageRange').value = pdfImagesMod.formatPageSelection(current);
  }
  clearResult();
  updateSettings();
}

async function pumpPdfPreview() {
  if (pdfPreview.pumping || job || active !== 'pdf-images') return;
  const session = pdfPreview.session;
  if (!session) return;
  pdfPreview.pumping = true;
  try {
    while (!job && active === 'pdf-images' && pdfPreview.session === session) {
      let target = 0;
      for (const p of pdfPreview.visible) {
        if (!pdfPreview.rendered.has(p)) {
          if (!target || p < target) target = p;
        }
      }
      if (!target) break;
      const card = $('pdfPages').querySelector(`[data-page="${target}"]`);
      if (!card) {
        pdfPreview.visible.delete(target);
        continue;
      }
      const res = await session.renderPage(target, { maxSide: 280, countImages: true });
      if (pdfPreview.session !== session) break;
      const url = URL.createObjectURL(res.blob);
      pdfPreview.rendered.set(target, { url, imageCount: res.imageCount });

      const thumb = card.querySelector('.pdf-page-thumb');
      const loading = thumb.querySelector('.pdf-page-loading');
      if (loading) loading.remove();
      const img = new Image();
      img.alt = '第 ' + target + ' 页缩略图';
      img.src = url;
      thumb.append(img);

      const countEl = card.querySelector('.pdf-page-count');
      if (countEl && res.imageCount !== null) {
        countEl.textContent = res.imageCount ? res.imageCount + ' 张图' : '无内嵌图';
        countEl.classList.toggle('has-img', res.imageCount > 0);
      }
    }
  } catch (error) {
    if (error?.name !== 'AbortError') console.warn(error);
  } finally {
    pdfPreview.pumping = false;
  }
}

async function openPageDialog(pageNum) {
  const session = pdfPreview.session;
  const total = items[0]?.pages || 0;
  if (!session || pageNum < 1 || pageNum > total) return;

  pdfPreview.dialogAbort?.abort();
  const controller = pdfPreview.dialogAbort = new AbortController();
  pdfPreview.dialogPage = pageNum;

  const cached = pdfPreview.rendered.get(pageNum);
  const countNote = cached?.imageCount != null
    ? (cached.imageCount ? ' · 含 ' + cached.imageCount + ' 张内嵌图' : ' · 无内嵌位图')
    : '';
  $('dialogPageTitle').textContent = '第 ' + pageNum + ' / ' + total + ' 页' + countNote;
  $('dialogPrev').disabled = pageNum <= 1;
  $('dialogNext').disabled = pageNum >= total;

  $('dialogImage').hidden = true;
  $('dialogLoading').hidden = false;
  $('dialogLoading').textContent = '正在渲染高清页面预览…';
  if (!$('pageDialog').open) $('pageDialog').showModal();
  syncPdfPageSelectionUI();

  try {
    const res = await session.renderPage(pageNum, {
      maxSide: 1280,
      countImages: cached?.imageCount == null,
      signal: controller.signal
    });
    if (controller !== pdfPreview.dialogAbort) return;
    if (pdfPreview.dialogUrl) URL.revokeObjectURL(pdfPreview.dialogUrl);
    const url = pdfPreview.dialogUrl = URL.createObjectURL(res.blob);
    if (res.imageCount !== null) {
      $('dialogPageTitle').textContent = '第 ' + pageNum + ' / ' + total + ' 页' +
        (res.imageCount ? ' · 含 ' + res.imageCount + ' 张内嵌图' : ' · 无内嵌位图');
    }
    $('dialogImage').src = url;
    $('dialogImage').alt = '第 ' + pageNum + ' 页高清预览';
    $('dialogImage').hidden = false;
    $('dialogLoading').hidden = true;
  } catch (error) {
    if (controller !== pdfPreview.dialogAbort || error?.name === 'AbortError') return;
    $('dialogLoading').textContent = '页面预览加载失败：' + error.message;
  }
}

function buildPdfPreview() {
  const item = items[0];
  if (active !== 'pdf-images' || !item?.preview) {
    $('pdfPreviewPanel').hidden = true;
    return;
  }
  if (pdfPreview.session === item.preview && $('pdfPages').childElementCount === item.pages) {
    $('pdfPreviewPanel').hidden = false;
    syncPdfPageSelectionUI();
    return;
  }

  pdfPreview.observer?.disconnect();
  pdfPreview.visible.clear();
  for (const { url } of pdfPreview.rendered.values()) {
    if (url) URL.revokeObjectURL(url);
  }
  pdfPreview.rendered.clear();
  pdfPreview.lastClicked = null;
  pdfPreview.session = item.preview;

  const container = $('pdfPages');
  container.replaceChildren();
  $('pdfPreviewPanel').hidden = false;

  pdfPreview.observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const p = Number(entry.target.dataset.page);
      if (entry.isIntersecting) pdfPreview.visible.add(p);
      else pdfPreview.visible.delete(p);
    }
    pumpPdfPreview();
  }, { root: container, rootMargin: '220px 0px' });

  const fragment = document.createDocumentFragment();
  for (let p = 1; p <= item.pages; p++) {
    const card = document.createElement('div');
    card.className = 'pdf-page-card is-all';
    card.setAttribute('role', 'listitem');
    card.tabIndex = 0;
    card.dataset.page = String(p);

    const thumb = document.createElement('div');
    thumb.className = 'pdf-page-thumb';

    const check = document.createElement('span');
    check.className = 'pdf-page-check';
    check.textContent = '全部';

    const zoom = document.createElement('button');
    zoom.type = 'button';
    zoom.className = 'pdf-page-zoom';
    zoom.textContent = '放大';
    zoom.title = '放大查看第 ' + p + ' 页';
    zoom.setAttribute('aria-label', '放大查看第 ' + p + ' 页');
    zoom.onclick = e => {
      e.stopPropagation();
      openPageDialog(p);
    };

    const loading = document.createElement('span');
    loading.className = 'pdf-page-loading';
    loading.textContent = '预览加载中…';

    thumb.append(check, zoom, loading);

    const foot = document.createElement('div');
    foot.className = 'pdf-page-foot';
    const label = document.createElement('strong');
    label.textContent = '第 ' + p + ' 页';
    const count = document.createElement('span');
    count.className = 'pdf-page-count';
    count.textContent = '…';
    foot.append(label, count);

    card.append(thumb, foot);
    card.onclick = e => togglePdfPage(p, e.shiftKey);
    card.onkeydown = e => {
      if (e.target !== card) return;
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        togglePdfPage(p, e.shiftKey);
      }
    };
    fragment.append(card);
    pdfPreview.observer.observe(card);
  }
  container.append(fragment);
  syncPdfPageSelectionUI();
}

function updateSettings() {
  const png = $('format').value === 'image/png';
  for (const row of $('options').querySelectorAll('label')) {
    row.hidden = !row.dataset.for.split(' ').includes(active) ||
      (row.id === 'qualityRow' && (tool.types === photo || active === 'pdf-images') && png) ||
      (row.id === 'pageRangeRow' && $('pageScope').value !== 'custom') ||
      (row.id === 'dpiRow' && active === 'pdf-images' && $('extractMode').value !== 'page');
  }
  $('level').value = $('quality').value + '%';
  let hint = tool.hint;
  if (active === 'pdf-word') hint = $('wordMode').value === 'text'
    ? '按行提取文字，表格、插图和分栏不会还原。无文字层的页面以图片保留，不做 OCR。'
    : '每页作为一张图片放入 Word，保留视觉版式，文字不可直接编辑。';
  if (active === 'pdf') hint = $('pdfMode').value === 'keep'
    ? '只重编码支持的内嵌图片，保留文字。纯文字或已经压缩过的文件可能不会变小。'
    : '每页转为 JPEG 后重建 PDF。文字不可搜索，链接、表单与批注等交互功能将丢失。';
  if (active === 'pdf-images') {
    $('pageRange').placeholder = items[0]?.pages
      ? '如 2 或 1, 3-5（共 ' + items[0].pages + ' 页）'
      : '如 2 或 1, 3-5, 8';
    const modeNote = $('extractMode').value === 'embedded'
      ? '按原始像素尺寸提取页面内的位图对象；若页面由矢量插图或复杂叠层组成，可切换为「整页转为图片」。'
      : '将所选页面按指定分辨率渲染为图片，完整保留矢量图、文字与版面。';
    const formatNote = png ? 'PNG 无损导出并保留透明通道。'
      : $('format').value === 'image/jpeg' ? 'JPEG 透明区域自动填充白色。' : 'WebP 兼顾较小体积与透明通道。';
    hint = modeNote + formatNote + '多张图片自动打包为 ZIP，也可在下方逐张预览下载。';
    syncPdfPageSelectionUI();
  }
  $('hint').textContent = hint;
}

function setBusy(busy) {
  drop.disabled = $('options').disabled = $('fields').disabled = $('strip').disabled = busy;
  $('run').disabled = busy || items.length < (active === 'join' ? 2 : 1);
  $('append').disabled = $('clear').disabled = busy;
  $('list').inert = $('cropper').inert = $('pdfPreviewPanel').inert =
    $('rotatePanel').inert = $('watermarkPanel').inert = $('dewatermarkPanel').inert = busy;
  $('cancel').disabled = false;
  $('cancel').hidden = bar.hidden = !busy;
  bar.removeAttribute('value');
  if (!busy && active === 'pdf-images') pumpPdfPreview();
}

function showFiles() {
  clearResult();
  $('list').replaceChildren();
  const meta = active === 'metadata';
  const batch = meta && items.length > 1;
  const writable = showMetadata(meta ? items : []);
  $('strip').hidden = !writable;
  $('run').hidden = meta && !writable;
  $('append').hidden = !meta || items.length !== 1;
  $('batchInfo').hidden = !batch;
  if (meta) {
    $('run').textContent = batch ? '批量写入并打包' : tool.action;
    $('strip').textContent = batch ? '批量清除并打包' : '清除元信息';
    $('clear').textContent = batch ? '清空列表' : '移除文件';
    if (!items.length) $('hint').textContent = tool.hint;
    if (batch) {
      const total = items.reduce((sum, item) => sum + item.file.size, 0);
      $('batchInfo').textContent = '已选 ' + items.length + ' 个文件 · ' + size(total) +
        (writable < items.length ? ' · ' + (items.length - writable) + ' 个无法打包' : '');
    }
  }
  if (active === 'rotate') {
    $('run').textContent = items.length > 1 ? '批量旋转并打包' : tool.action;
  } else if (active === 'watermark') {
    $('run').textContent = items.length > 1 ? '批量加水印并打包' : tool.action;
  }
  if (active === 'video') {
    const large = items[0]?.file.size > memoryLimit;
    $('run').textContent = large ? '选择保存位置并压缩' : tool.action;
    if (large && !window.showSaveFilePicker) message('当前浏览器无法将大视频直接写入磁盘。请用桌面 Chrome 或 Edge 通过 HTTPS 打开。', true);
  }
  $('clear').hidden = !items.length;
  drop.classList.toggle('compact', !!items.length);
  const multiple = meta ? batch : tool.multi;
  drop.querySelector('span').textContent = !items.length ? '点击选择' : multiple ? '继续添加' : '更换文件';
  items.forEach(({ file, url, width, height, pages }, i) => {
    const li = document.createElement('li');
    if (url && !['crop', 'dewatermark'].includes(active)) {
      const image = new Image();
      image.alt = '';
      image.src = url;
      li.append(image);
    }
    const name = document.createElement('span');
    name.textContent = (multiple ? (i + 1) + '. ' : '') + file.name;
    name.title = file.name;
    const info = document.createElement('small');
    info.textContent = (width ? width + ' × ' + height + ' · ' : '') +
      (pages ? '共 ' + pages + ' 页 · ' : '') + size(file.size);
    const reason = batch && skipReason(items[i]);
    if (reason) {
      info.textContent = reason;
      info.className = 'issue';
    }
    name.append(info);
    li.append(name);
    if (multiple) {
      for (const [text, label, delta] of [['↑', '上移', -1], ['↓', '下移', 1], ['×', '移除', 0]]) {
        if (batch && delta) continue;
        const button = document.createElement('button');
        button.textContent = text;
        button.title = label;
        button.setAttribute('aria-label', label + ' ' + file.name);
        button.disabled = !items[i + delta];
        button.onclick = () => {
          const [item] = items.splice(i, 1);
          if (delta) items.splice(i + delta, 0, item);
          showFiles();
        };
        li.append(button);
      }
    }
    $('list').append(li);
  });
  $('cropper').hidden = active !== 'crop' || !items.length;
  if (!$('cropper').hidden) {
    $('source').src = items[0].url;
    fullCrop();
  }
  buildPdfPreview();
  showImageEditors(active, items);
  if (active === 'pdf-images') updateSettings();
  setBusy(false);
}

function clearFiles() {
  job?.abort();
  job = null;
  destroyPdfPreview();
  clearImageEditors();
  $('source').removeAttribute('src');
  if (items[0]?.url?.startsWith('blob:')) URL.revokeObjectURL(items[0].url);
  items.length = 0;
  showFiles();
}

function selectTool() {
  if (location.hash === '#clean') history.replaceState(null, '', '#metadata');
  const key = location.hash.slice(1);
  const next = Object.hasOwn(tools, key) ? key : 'word-pdf';
  if (next === active) return;
  active = next;
  tool = tools[active];
  for (const link of links) {
    const selected = link.hash === '#' + active;
    link.setAttribute('aria-current', selected ? 'page' : 'false');
    if (selected) $('heading').textContent = link.textContent;
  }
  document.title = $('heading').textContent + ' · 文件处理';
  $('intro').textContent = tool.intro;
  $('run').textContent = tool.action;
  $('clear').textContent = '清空';
  input.multiple = !!tool.multi;
  input.accept = tool.types && tool.types.split(',').map(t => '.' + t).join(',');
  const formats = tool.types === photo ? '静态 JPG、PNG、WebP、AVIF' : tool.types.toUpperCase().replaceAll(',', '、');
  drop.querySelector('small').textContent = active === 'metadata'
    ? 'JPG、PNG、WebP、AVIF · MP4、M4V、MOV、WebM、MKV · PDF、DOCX、XLSX、PPTX'
    : active === 'video'
    ? formats + ' · 支持数 GiB 大视频'
    : formats + (tool.multi ? ' · 可多选，共' : ' · 单个') + ' ≤ ' + tool.limit + ' MiB';
  $('format').value = ['image', 'pdf-images'].includes(active) ? 'image/webp' : 'image/png';
  $('quality').value = active === 'pdf' ? 70 : 80;
  $('dpi').value = active === 'pdf-images' ? '150' : '96';
  if (active === 'pdf-images') {
    $('extractMode').value = 'embedded';
    $('pageScope').value = 'all';
    $('pageRange').value = '';
  }
  resetToolEditorDefaults(active);
  updateSettings();
  clearFiles();
}

async function addFiles(files, append = false) {
  if (job || !files.length) return;
  clearResult();
  const list = Array.from(files);
  const types = tool.types.split(',');
  if (tool.types && list.some(f => !types.includes(f.name.split('.').pop().toLowerCase()))) {
    return message('请选择 ' + types.join('、').toUpperCase() + ' 文件。', true);
  }
  if (!tool.multi && list.length > 1) return message('此工具每次处理一个文件。', true);
  const newSize = list.reduce((n, f) => n + f.size, 0);
  const previous = tool.multi ? items.reduce((n, item) => n + item.file.size, 0) : 0;
  if (tool.limit && newSize + previous > tool.limit * 1048576) return message('文件大小超出 ' + tool.limit + ' MiB，请先缩小或分批处理。', true);
  if (active !== 'metadata' && list.some(f => !f.size)) return message('文件为空，请重新选择。', true);
  const meta = active === 'metadata';
  if (meta && items.length === 1 && !append) clearFiles();
  const batch = meta && items.length + list.length > 1;
  const next = [];
  const controller = job = new AbortController();
  setBusy(true);
  message(active === 'metadata' ? '正在提取元信息…' : '正在读取文件…');
  try {
    for (const file of list) {
      const item = { file };
      if (meta) {
        if (batch) {
          bar.value = next.length / list.length;
          message('正在提取 ' + (next.length + 1) + ' / ' + list.length + ' · ' + file.name);
        }
        try {
          item.metadata = await readMetadata(file, controller.signal);
        } catch (error) {
          if (!batch || controller.signal.aborted) throw error;
          item.metadata = { readOnly: '读取失败。' + error.message };
        }
        controller.signal.throwIfAborted();
      }
      if (active === 'pdf-images') {
        pdfImagesMod = await import('./pdf-images.js?v=7');
        controller.signal.throwIfAborted();
        item.preview = await pdfImagesMod.openPdfPreview(file, controller.signal);
        item.pages = item.preview.numPages;
        controller.signal.throwIfAborted();
      }
      if (tool.types === photo) {
        const bitmap = await createImageBitmap(file);
        item.width = bitmap.width;
        item.height = bitmap.height;
        try {
          controller.signal.throwIfAborted();
          if (active === 'crop') {
            item.url = URL.createObjectURL(file);
          } else {
            // 只保留小缩略图，多图排序时不让浏览器一直解码整组原图。
            const thumbnail = document.createElement('canvas');
            const scale = Math.min(1, 100 / Math.max(bitmap.width, bitmap.height));
            thumbnail.width = Math.max(1, Math.round(bitmap.width * scale));
            thumbnail.height = Math.max(1, Math.round(bitmap.height * scale));
            thumbnail.getContext('2d').drawImage(bitmap, 0, 0, thumbnail.width, thumbnail.height);
            item.url = thumbnail.toDataURL();
          }
        } finally {
          bitmap.close();
        }
      }
      next.push(item);
    }
    if (!tool.multi) {
      destroyPdfPreview();
      if (items[0]?.url?.startsWith('blob:')) URL.revokeObjectURL(items[0].url);
      items.length = 0;
    }
    items.push(...next);
    showFiles();
  } catch (error) {
    for (const item of next) item.preview?.destroy();
    if (controller === job) message(controller.signal.aborted ? '已取消' : '文件读取失败。' + error.message, !controller.signal.aborted);
  } finally {
    if (controller === job) {
      job = null;
      setBusy(false);
    }
  }
}

function cropBounds() {
  return Object.fromEntries(controls.map(input => [input.id, input.valueAsNumber]));
}

function drawCrop() {
  clearResult();
  const { x, y, w, h } = cropBounds();
  const { width, height } = items[0];
  $('x').max = width - 1;
  $('y').max = height - 1;
  $('w').max = width - x;
  $('h').max = height - y;
  $('box').hidden = controls.some(c => !c.validity.valid);
  Object.assign($('box').style, {
    left: x / width * 100 + '%', top: y / height * 100 + '%',
    width: w / width * 100 + '%', height: h / height * 100 + '%'
  });
}

function fullCrop() {
  $('x').value = $('y').value = 0;
  $('w').value = items[0].width;
  $('h').value = items[0].height;
  drawCrop();
}

const surface = $('surface');
surface.onpointerdown = event => {
  if (event.button !== 0 || !event.isPrimary) return;
  surface.setPointerCapture(event.pointerId);
  const rect = surface.getBoundingClientRect();
  const { width, height } = items[0];
  const getX = e => Math.round(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * width);
  const getY = e => Math.round(Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)) * height);
  const x = getX(event), y = getY(event);
  surface.onpointermove = e => {
    if (e.pointerId !== event.pointerId) return;
    $('x').value = Math.min(x, getX(e), width - 1);
    $('y').value = Math.min(y, getY(e), height - 1);
    $('w').value = Math.max(1, Math.abs(x - getX(e)));
    $('h').value = Math.max(1, Math.abs(y - getY(e)));
    drawCrop();
  };
  surface.onlostpointercapture = () => surface.onpointermove = null;
};

function renderImageGallery(images, extractMode) {
  const grid = document.createElement('div');
  grid.className = 'image-grid';
  const PAGE_BATCH = 60;
  let rendered = 0;

  const appendBatch = () => {
    const end = Math.min(images.length, rendered + PAGE_BATCH);
    for (; rendered < end; rendered++) {
      const item = images[rendered];
      const url = URL.createObjectURL(item.blob);
      const card = document.createElement('div');
      card.className = 'image-card';

      const thumb = document.createElement('div');
      thumb.className = 'image-thumb';
      const img = new Image();
      img.loading = 'lazy';
      img.alt = item.name;
      img.src = url;
      thumb.append(img);

      const meta = document.createElement('div');
      meta.className = 'image-meta';
      const text = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = item.label || (extractMode === 'page'
        ? '第 ' + item.page + ' 页'
        : '第 ' + item.page + ' 页 #' + item.index);
      title.title = item.name;
      const detail = document.createElement('small');
      detail.textContent = item.width + ' × ' + item.height + ' · ' + size(item.blob.size);
      text.append(title, detail);

      const save = document.createElement('a');
      save.href = url;
      save.download = item.name;
      save.textContent = '下载';
      save.setAttribute('aria-label', '下载 ' + item.name);
      meta.append(text, save);

      card.append(thumb, meta);
      grid.append(card);
    }
    if (rendered < images.length) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'plain image-more';
      more.textContent = '显示其余 ' + (images.length - rendered) + ' 张预览';
      more.onclick = () => {
        more.remove();
        appendBatch();
      };
      grid.append(more);
    }
  };

  appendBatch();
  $('preview').append(grid);
}

function presentBatchImages(batchOut, format, qualityPct) {
  const formatName = { 'image/webp': 'WebP', 'image/jpeg': 'JPEG', 'image/png': 'PNG' }[format] || 'PNG';
  const formatDesc = format === 'image/png' ? formatName + '（无损）' : formatName + ' · 质量 ' + qualityPct + '%';
  const download = $('download');
  download.textContent = '下载全部 ZIP';
  download.download = batchOut.name;
  download.href = URL.createObjectURL(batchOut.blob);
  download.hidden = false;
  $('print').hidden = true;
  $('outName').textContent = batchOut.name;
  $('summary').textContent = '已处理 ' + batchOut.images.length + ' 张图片 · ' + formatDesc + ' · ZIP ' + size(batchOut.blob.size);
  renderImageGallery(batchOut.images);
  $('result').hidden = false;
}

function presentPdfImages(extraction, format, qualityPct) {
  const formatName = { 'image/webp': 'WebP', 'image/jpeg': 'JPEG', 'image/png': 'PNG' }[format] || 'PNG';
  const formatDesc = format === 'image/png' ? formatName + '（无损）' : formatName + ' · 质量 ' + qualityPct + '%';
  const download = $('download');
  download.textContent = extraction.isZip ? '下载全部 ZIP' : '下载图片';
  download.download = extraction.name;
  download.href = URL.createObjectURL(extraction.blob);
  download.hidden = false;
  $('print').hidden = true;
  $('outName').textContent = extraction.name;

  if (!extraction.isZip) {
    const only = extraction.images[0];
    $('summary').textContent = '第 ' + only.page + ' 页（共 ' + extraction.totalPages + ' 页）· ' +
      only.width + ' × ' + only.height + ' · ' + formatDesc + ' · ' + size(only.blob.size);
    const img = new Image();
    img.alt = only.name;
    img.src = download.href;
    $('preview').append(img);
    $('result').hidden = false;
    return;
  }

  const scopeDesc = extraction.extractMode === 'page'
    ? '已将 ' + extraction.images.length + ' 页转为图片（文档共 ' + extraction.totalPages + ' 页）'
    : '共提取 ' + extraction.images.length + ' 张图片（来自 ' + extraction.pagesWithImages + ' / ' +
      extraction.selectedPages + ' 页，文档共 ' + extraction.totalPages + ' 页）';
  $('summary').textContent = scopeDesc + ' · ' + formatDesc + ' · ZIP ' + size(extraction.blob.size);
  renderImageGallery(extraction.images, extraction.extractMode);
  $('result').hidden = false;
}

function present(blob, elapsed, name, skippedCount = 0) {
  const saved = blob instanceof File;
  const ext = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png', 'video/mp4': 'mp4' };
  const suffix = ext[blob.type] || (active === 'pdf-word' ? 'docx' : 'pdf');
  const filename = items[0].file.name.replace(/\.[^.]+$/, '') + '-' + active;
  const download = $('download');
  const zip = active === 'metadata' && items.length > 1;
  download.textContent = zip ? '下载 ZIP' : '下载';
  download.download = name || filename + '.' + suffix;
  download.href = URL.createObjectURL(blob);
  download.hidden = saved;
  $('print').hidden = true;
  $('outName').textContent = saved ? '已保存 · ' + blob.name : download.download;
  const total = items.reduce((sum, item) => sum + item.file.size, 0);
  let summary = size(total) + ' → ' + size(blob.size);
  if (zip) summary = '已打包 ' + (items.length - skippedCount) + ' / ' + items.length + ' 个文件 · ' + size(blob.size);
  else if (active === 'metadata') summary += ' · 「导出 JSON」仍使用原文件信息';
  if (['video', 'image', 'pdf'].includes(active)) {
    summary += blob.size < total ? ' · 减少 ' + ((1 - blob.size / total) * 100).toFixed(1) + '%' : ' · 未变小，建议保留原文件或降低质量';
  }
  if (active === 'video') summary += ' · 耗时 ' + elapsed.toFixed(1) + ' 秒';
  $('summary').textContent = summary;
  if (blob.type.startsWith('image/')) {
    const img = new Image();
    img.alt = '处理结果';
    img.onload = () => {
      if (img.isConnected) $('summary').textContent = summary + ' · ' + img.naturalWidth + ' × ' + img.naturalHeight;
    };
    img.src = download.href;
    $('preview').append(img);
  } else if (blob.type.startsWith('video/')) {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.controls = true;
    video.onerror = () => {
      if (!video.isConnected) return;
      video.remove();
      $('summary').textContent = summary + ' · 浏览器无法预览此视频，请用本地播放器查看。';
    };
    video.src = download.href;
    $('preview').append(video);
  }
  $('result').hidden = false;
}

async function run(strip = false) {
  if (job) return;
  if (active === 'crop' && controls.some(c => !c.reportValidity())) return;
  if (active === 'join' && !$('gap').reportValidity()) return;
  if (active === 'pdf-images' && $('pageScope').value === 'custom' && !$('pageRange').value.trim()) {
    $('pageRange').focus();
    return message('请输入要提取的页码或范围，如 2 或 1, 3-5。', true);
  }
  clearResult();
  const controller = job = new AbortController();
  const { signal } = controller;
  const { file, metadata } = items[0];
  setBusy(true);
  const options = {
    signal,
    progress: (n, position, elapsed) => {
      if (signal.aborted) return;
      bar.value = n;
      if (active === 'metadata') {
        const label = items.length > 1 ? ' · ' + position : '';
        message('正在处理元信息… ' + (n * 100).toFixed(1) + '%' + label);
      }
      if (active === 'pdf-images') {
        message('正在提取图片… ' + Math.round(n * 100) + '%' + (position ? ' · ' + position : ''));
      }
      if (['rotate', 'watermark'].includes(active)) {
        message('正在处理图片… ' + Math.round(n * 100) + '%' + (position ? ' · ' + position : ''));
      }
      if (active === 'dewatermark') {
        message('正在消除水印… ' + Math.round(n * 100) + '%');
      }
      if (active === 'video') {
        const remaining = n > 0.01 ? ' · 预计剩余 ' + duration(elapsed / n - elapsed) : '';
        message('压缩 ' + (n * 100).toFixed(1) + '% · 已处理视频 ' + duration(position) + ' · 已用时 ' + duration(elapsed) + remaining);
      }
    },
    saving: () => {
      if (signal.aborted) return;
      $('cancel').disabled = true;
      bar.value = 1;
      message('正在完成本地写入…');
    },
    quality: $('quality').valueAsNumber / 100, format: $('format').value,
    dpi: Number($('dpi').value), maxHeight: Number($('height').value),
    mode: active === 'pdf-word' ? $('wordMode').value : $('pdfMode').value,
    axis: $('axis').value, gap: $('gap').valueAsNumber, paper: $('paper').value,
    side: active === 'image' ? Number($('side').value) : 0,
    crop: active === 'crop' ? cropBounds() : null
  };
  message('正在本地处理…');
  try {
    let result, elapsed, skipped;
    if (active === 'word-pdf') {
      const { previewWord } = await import('./word.js');
      signal.throwIfAborted();
      $('print').hidden = $('download').hidden = true;
      $('outName').textContent = '打印预览';
      $('summary').textContent = '请在打印窗口中选择「另存为 PDF」。';
      $('result').hidden = false;
      const frame = await previewWord(file, $('preview'), signal);
      $('print').onclick = () => frame.contentWindow.print();
      $('print').hidden = false;
    } else if (active === 'pdf-images') {
      const { extractPdfImages } = pdfImagesMod || await import('./pdf-images.js?v=7');
      signal.throwIfAborted();
      const extraction = await extractPdfImages(file, {
        ...options,
        extractMode: $('extractMode').value,
        pageScope: $('pageScope').value,
        pageRange: $('pageRange').value
      });
      signal.throwIfAborted();
      presentPdfImages(extraction, options.format, $('quality').valueAsNumber);
    } else if (active === 'rotate' || active === 'watermark') {
      const batchOut = active === 'rotate'
        ? await executeRotate(items, options)
        : await executeWatermark(items, options);
      signal.throwIfAborted();
      if (batchOut.isZip) {
        presentBatchImages(batchOut, options.format, $('quality').valueAsNumber);
      } else {
        present(batchOut.blob, elapsed, batchOut.name);
      }
    } else if (active === 'dewatermark') {
      const cleanOut = await executeDewatermark(file, options);
      signal.throwIfAborted();
      present(cleanOut.blob, elapsed, cleanOut.name);
    } else {
      switch (active) {
        case 'pdf-word': result = await (await import('./pdf.js')).pdfToWord(file, options); break;
        case 'pdf': result = await (await import('./pdf.js')).compressPdf(file, options); break;
        case 'video': ({ output: result, elapsed } = await compressVideo(file, options)); break;
        case 'images-pdf': result = await imagesToPdf(items, options); break;
        case 'join': result = await joinImages(items, options); break;
        case 'metadata': {
          const fields = strip ? null : editedFields();
          options.removeLocation = !strip && $('removeLocation')?.checked;
          if (items.length > 1) {
            options.name = strip ? 'clean.zip' : 'metadata.zip';
            ({ blob: result, skipped } = await writeBatch(items, fields, options));
            break;
          }
          options.name = metadata.name(strip);
          result = await metadata.write(fields, options);
          break;
        }
        default: result = await processImage(file, options);
      }
      signal.throwIfAborted();
      if (skipped?.length) {
        $('skipped').hidden = false;
        $('skipped').open = !result;
        $('skipped').querySelector('summary').textContent = '已跳过 ' + skipped.length + ' 个文件，查看原因';
        $('skipped').querySelector('p').textContent = skipped.join('\n');
        if (!result) return message('没有成功处理的文件，未生成 ZIP。', true);
      }
      present(result, elapsed, options.name, skipped?.length);
    }
    message('');
    $('result').scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (controller !== job) return;
    clearResult();
    const cancelled = signal.aborted || error.name === 'AbortError';
    message(cancelled ? '已取消' : '处理失败。' + error.message, !cancelled);
  } finally {
    if (controller === job) {
      job = null;
      setBusy(false);
    }
  }
}

$('options').oninput = e => {
  clearResult();
  updateSettings();
  if (e.target === $('format')) refreshImageEditorFormat(active);
  if (e.target === $('pageScope') && $('pageScope').value === 'custom') $('pageRange').focus();
};
$('pageRange').onkeydown = e => {
  if (e.key === 'Enter' && !$('run').disabled) {
    e.preventDefault();
    run();
  }
};
$('selectAllPages').onclick = () => {
  $('pageScope').value = 'all';
  $('pageRange').value = '';
  pdfPreview.lastClicked = null;
  clearResult();
  updateSettings();
};
$('clearPages').onclick = () => {
  $('pageScope').value = 'custom';
  $('pageRange').value = '';
  pdfPreview.lastClicked = null;
  clearResult();
  updateSettings();
};
$('invertPages').onclick = () => {
  if (!items[0]?.pages || !pdfImagesMod) return;
  const total = items[0].pages;
  const current = pdfImagesMod.inspectPageSelection($('pageScope').value, $('pageRange').value, total).pages;
  const inverted = [];
  for (let p = 1; p <= total; p++) {
    if (!current.has(p)) inverted.push(p);
  }
  $('pageScope').value = 'custom';
  $('pageRange').value = pdfImagesMod.formatPageSelection(inverted);
  pdfPreview.lastClicked = null;
  clearResult();
  updateSettings();
};
$('dialogPrev').onclick = () => openPageDialog(pdfPreview.dialogPage - 1);
$('dialogNext').onclick = () => openPageDialog(pdfPreview.dialogPage + 1);
$('dialogToggleSelect').onclick = () => {
  if (pdfPreview.dialogPage) togglePdfPage(pdfPreview.dialogPage);
};
$('dialogClose').onclick = closePageDialog;
$('pageDialog').onclose = cleanupDialogPreview;
$('pageDialog').onclick = e => {
  if (e.target === $('pageDialog')) closePageDialog();
};
$('pageDialog').onkeydown = e => {
  if (e.key === 'ArrowLeft' && !$('dialogPrev').disabled) {
    e.preventDefault();
    openPageDialog(pdfPreview.dialogPage - 1);
  } else if (e.key === 'ArrowRight' && !$('dialogNext').disabled) {
    e.preventDefault();
    openPageDialog(pdfPreview.dialogPage + 1);
  }
};
$('bounds').oninput = drawCrop;
$('full').onclick = fullCrop;
$('fields').oninput = clearResult;
$('run').onclick = () => run();
$('strip').onclick = () => run(true);
$('clear').onclick = clearFiles;
$('cancel').onclick = () => { job.abort(); message('正在取消…'); };
drop.onclick = () => input.click();
$('append').onclick = () => $('more').click();
$('more').onchange = () => { addFiles($('more').files, true); $('more').value = ''; };
input.onchange = () => { addFiles(input.files); input.value = ''; };
document.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
document.ondragleave = e => { if (!e.relatedTarget) drop.classList.remove('over'); };
document.ondrop = e => {
  e.preventDefault();
  drop.classList.remove('over');
  addFiles(e.dataTransfer.files);
};
bindImageEditorEvents(clearResult);
window.addEventListener('hashchange', selectTool);
selectTool();
