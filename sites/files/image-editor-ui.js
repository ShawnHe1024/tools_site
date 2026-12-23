import {
  applyDihedralAction,
  computeRotatedDimensions,
  renderRotatedToCanvas,
  processRotateBatch,
  WATERMARK_PRESETS,
  drawWatermarkOverlay,
  processWatermarkBatch,
  hexToRgbTuple,
  rgbTupleToHex,
  runDewatermarkWorker,
  encodeRgbaImage,
  previewUnmixOnCanvas
} from './image-tools.js?v=7';
import { safeStem } from './pdf-images.js?v=7';

const $ = id => document.getElementById(id);
const PREVIEW_MAX_SIDE = 1080;
const DEWATERMARK_MAX_PIXELS = 16_000_000;
const DEWATERMARK_MAX_SIDE = 8192;

const rotateState = {
  quadrant: 0,
  flipX: false,
  fineDeg: 0,
  edgeMode: 'crop',
  previewIndex: 0,
  previewBitmap: null,
  srcW: 0,
  srcH: 0,
  token: 0
};

const wmState = {
  wmType: 'text',
  layout: 'tile',
  text: '仅供内部使用',
  color: '#ffffff',
  font: 'sans',
  shadow: 'shadow',
  sizePct: 4.5,
  opacity: 35,
  angleDeg: -30,
  gapFactor: 2.2,
  preset: 'br',
  normX: 0.86,
  normY: 0.88,
  logoBitmap: null,
  logoName: '',
  previewIndex: 0,
  previewBitmap: null,
  srcW: 0,
  srcH: 0,
  token: 0
};

const dwState = {
  mode: 'inpaint', // 'inpaint' | 'unmix'
  tool: 'brush',   // 'brush' | 'rect' | 'eraser'
  brushSize: 28,
  radius: 10,
  pickerTarget: 'watermark', // 'watermark' | 'paper'
  targetColor: '#c8c8c8',
  paperColor: '#ffffff',
  tolerance: 38,
  protectDark: 55,
  width: 0,
  height: 0,
  originalRgba: null,
  currentRgba: null,
  unmixPreviewSource: null,
  imageUndo: [],
  maskUndo: [],
  comparing: false,
  rafId: 0,
  token: 0
};

let onDirtyCallback = null;

async function loadScaledPreviewBitmap(file) {
  const full = await createImageBitmap(file);
  const srcW = full.width;
  const srcH = full.height;
  if (Math.max(srcW, srcH) <= PREVIEW_MAX_SIDE) {
    return { bitmap: full, srcW, srcH };
  }
  try {
    const scale = PREVIEW_MAX_SIDE / Math.max(srcW, srcH);
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(full, 0, 0, w, h);
    const scaled = await createImageBitmap(c);
    c.width = c.height = 0;
    return { bitmap: scaled, srcW, srcH };
  } finally {
    full.close();
  }
}

function populateBatchInspect(selectEl, items, selectedIdx, onChange) {
  selectEl.replaceChildren();
  selectEl.hidden = items.length <= 1;
  if (items.length <= 1) return;
  items.forEach((item, idx) => {
    selectEl.add(new Option(`预览第 ${idx + 1} 张：${item.file.name}`, String(idx)));
  });
  selectEl.value = String(Math.min(selectedIdx, items.length - 1));
  selectEl.onchange = () => onChange(Number(selectEl.value));
}

// ==================== 1. 旋转与翻转 ====================

export function drawRotatePreview() {
  if (!rotateState.previewBitmap || $('rotatePanel').hidden) return;
  const format = $('format').value;
  const { quadrant, flipX, fineDeg, edgeMode, srcW, srcH, previewBitmap } = rotateState;
  renderRotatedToCanvas(
    previewBitmap,
    previewBitmap.width,
    previewBitmap.height,
    { quadrant, flipX, fineDeg, edgeMode },
    format,
    $('rotateCanvas'),
    680
  );
  const fullDims = computeRotatedDimensions(srcW, srcH, { quadrant, fineDeg, edgeMode });
  const angleNote = (quadrant * 90 + fineDeg);
  const flipNote = flipX ? ' · 水平镜像' : '';
  $('rotateMeta').textContent = `原图 ${srcW} × ${srcH} → 输出 ${fullDims.width} × ${fullDims.height}` +
    (angleNote || flipX ? `（旋转 ${quadrant * 90}°${fineDeg ? (fineDeg > 0 ? ' + ' : ' - ') + Math.abs(fineDeg) + '°' : ''}${flipNote}）` : '（未旋转）');
  $('rotateFineOut').value = (fineDeg > 0 ? '+' : '') + fineDeg + '°';
  $('rotateGrid').hidden = fineDeg === 0;
}

async function setRotatePreviewItem(items, idx) {
  const token = ++rotateState.token;
  rotateState.previewIndex = Math.max(0, Math.min(idx, items.length - 1));
  if (rotateState.previewBitmap) {
    rotateState.previewBitmap.close();
    rotateState.previewBitmap = null;
  }
  if (!items.length) return;
  const { bitmap, srcW, srcH } = await loadScaledPreviewBitmap(items[rotateState.previewIndex].file);
  if (token !== rotateState.token) {
    bitmap.close();
    return;
  }
  rotateState.previewBitmap = bitmap;
  rotateState.srcW = srcW;
  rotateState.srcH = srcH;
  drawRotatePreview();
}

// ==================== 2. 添加水印 ====================

function syncWatermarkControlVisibility() {
  const isText = wmState.wmType === 'text';
  const isTile = wmState.layout === 'tile';
  for (const el of $('watermarkPanel').querySelectorAll('[data-wm-type]')) {
    el.hidden = el.dataset.wmType !== wmState.wmType;
  }
  for (const el of $('watermarkPanel').querySelectorAll('[data-wm-layout]')) {
    el.hidden = el.dataset.wmLayout !== wmState.layout;
  }
  $('wmSizeOut').value = wmState.sizePct + '%';
  $('wmOpacityOut').value = wmState.opacity + '%';
  $('wmAngleOut').value = (wmState.angleDeg > 0 ? '+' : '') + wmState.angleDeg + '°';
  $('wmGapOut').value = wmState.gapFactor.toFixed(1) + '×';
  $('wmStage').classList.toggle('draggable', !isTile);
  $('wmDragTip').hidden = isTile;
  if (!isText) {
    $('wmLogoName').textContent = wmState.logoBitmap
      ? `已选 Logo：${wmState.logoName}（${wmState.logoBitmap.width} × ${wmState.logoBitmap.height}）`
      : '尚未选择水印图片，请选择透明 PNG / WebP / SVG / JPG';
  }
}

export function drawWatermarkPreview() {
  if (!wmState.previewBitmap || $('watermarkPanel').hidden) return;
  const canvas = $('wmCanvas');
  const bmp = wmState.previewBitmap;
  const scale = Math.min(1, 720 / Math.max(bmp.width, bmp.height, 1));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  if ($('format').value === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  } else {
    ctx.clearRect(0, 0, w, h);
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  drawWatermarkOverlay(ctx, w, h, {
    ...wmState,
    opacity: wmState.opacity / 100
  }, wmState.logoBitmap);
}

async function setWatermarkPreviewItem(items, idx) {
  const token = ++wmState.token;
  wmState.previewIndex = Math.max(0, Math.min(idx, items.length - 1));
  if (wmState.previewBitmap) {
    wmState.previewBitmap.close();
    wmState.previewBitmap = null;
  }
  if (!items.length) return;
  const { bitmap, srcW, srcH } = await loadScaledPreviewBitmap(items[wmState.previewIndex].file);
  if (token !== wmState.token) {
    bitmap.close();
    return;
  }
  wmState.previewBitmap = bitmap;
  wmState.srcW = srcW;
  wmState.srcH = srcH;
  syncWatermarkControlVisibility();
  drawWatermarkPreview();
}

// ==================== 3. 去除水印 ====================

function updateDewatermarkButtons() {
  const isInpaint = dwState.mode === 'inpaint';
  for (const el of $('dewatermarkPanel').querySelectorAll('[data-dw-mode]')) {
    el.hidden = el.dataset.dwMode !== dwState.mode;
  }
  for (const btn of $('dewatermarkPanel').querySelectorAll('[data-dw-tool]')) {
    btn.classList.toggle('active-pill', btn.dataset.dwTool === dwState.tool);
  }
  for (const btn of $('dewatermarkPanel').querySelectorAll('[data-dw-pick]')) {
    btn.classList.toggle('active-pill', btn.dataset.dwPick === dwState.pickerTarget);
  }
  $('dwMaskCanvas').hidden = !isInpaint || dwState.comparing;
  $('dwBrushOut').value = dwState.brushSize + 'px';
  $('dwRadiusOut').value = dwState.radius + 'px';
  $('dwTolOut').value = String(dwState.tolerance);
  $('dwProtectOut').value = String(dwState.protectDark);
  $('dwUndoMask').disabled = !dwState.maskUndo.length;
  $('dwUndoImage').disabled = !dwState.imageUndo.length;
  $('dwStage').dataset.cursor = isInpaint ? dwState.tool : 'eyedropper';
}

function renderDwBaseCanvas(rgba) {
  if (!rgba || !dwState.width) return;
  const canvas = $('dwBaseCanvas');
  if (canvas.width !== dwState.width || canvas.height !== dwState.height) {
    canvas.width = dwState.width;
    canvas.height = dwState.height;
  }
  canvas.getContext('2d').putImageData(
    new ImageData(new Uint8ClampedArray(rgba), dwState.width, dwState.height),
    0,
    0
  );
}

function scheduleUnmixLivePreview() {
  if (dwState.mode !== 'unmix' || !dwState.unmixPreviewSource) return;
  if (dwState.rafId) cancelAnimationFrame(dwState.rafId);
  dwState.rafId = requestAnimationFrame(() => {
    dwState.rafId = 0;
    if (dwState.mode !== 'unmix' || !dwState.unmixPreviewSource || dwState.comparing) return;
    previewUnmixOnCanvas(dwState.unmixPreviewSource, $('dwBaseCanvas'), {
      targetColor: hexToRgbTuple(dwState.targetColor),
      paperColor: hexToRgbTuple(dwState.paperColor),
      tolerance: dwState.tolerance,
      protectDark: dwState.protectDark
    });
  });
}

function clearDwMask(saveUndo = false) {
  const maskCanvas = $('dwMaskCanvas');
  if (!maskCanvas.width || !maskCanvas.height) return;
  if (saveUndo && hasDwMaskPixels()) pushMaskUndo();
  maskCanvas.getContext('2d').clearRect(0, 0, maskCanvas.width, maskCanvas.height);
  updateDewatermarkButtons();
}

function pushMaskUndo() {
  const maskCanvas = $('dwMaskCanvas');
  if (!maskCanvas.width || !maskCanvas.height) return;
  const data = maskCanvas.getContext('2d').getImageData(0, 0, maskCanvas.width, maskCanvas.height);
  // 仅保存单通道掩码位，省去 75% 内存
  const alpha = new Uint8Array(maskCanvas.width * maskCanvas.height);
  for (let i = 0, p = 3; i < alpha.length; i++, p += 4) {
    alpha[i] = data.data[p] > 20 ? 255 : 0;
  }
  dwState.maskUndo.push(alpha);
  if (dwState.maskUndo.length > 12) dwState.maskUndo.shift();
  updateDewatermarkButtons();
}

function restoreMaskFromAlpha(alpha) {
  const maskCanvas = $('dwMaskCanvas');
  const ctx = maskCanvas.getContext('2d');
  const img = ctx.createImageData(maskCanvas.width, maskCanvas.height);
  for (let i = 0, p = 0; i < alpha.length; i++, p += 4) {
    if (alpha[i]) {
      img.data[p] = 224;
      img.data[p + 1] = 62;
      img.data[p + 2] = 45;
      img.data[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

function extractCurrentMask() {
  const maskCanvas = $('dwMaskCanvas');
  const { width, height } = maskCanvas;
  const raw = maskCanvas.getContext('2d').getImageData(0, 0, width, height).data;
  const mask = new Uint8Array(width * height);
  let count = 0;
  for (let i = 0, p = 3; i < mask.length; i++, p += 4) {
    if (raw[p] > 20) {
      mask[i] = 255;
      count++;
    }
  }
  return { mask, count };
}

function hasDwMaskPixels() {
  const maskCanvas = $('dwMaskCanvas');
  if (!maskCanvas.width) return false;
  const raw = maskCanvas.getContext('2d').getImageData(0, 0, maskCanvas.width, maskCanvas.height).data;
  for (let p = 3; p < raw.length; p += 4) {
    if (raw[p] > 20) return true;
  }
  return false;
}

function buildUnmixPreviewSource() {
  if (!dwState.currentRgba) return;
  const { width, height } = dwState;
  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = width;
  fullCanvas.height = height;
  fullCanvas.getContext('2d').putImageData(
    new ImageData(new Uint8ClampedArray(dwState.currentRgba), width, height),
    0,
    0
  );
  const scale = Math.min(1, 1100 / Math.max(width, height, 1));
  const pw = Math.max(1, Math.round(width * scale));
  const ph = Math.max(1, Math.round(height * scale));
  const prevCanvas = document.createElement('canvas');
  prevCanvas.width = pw;
  prevCanvas.height = ph;
  const pCtx = prevCanvas.getContext('2d');
  pCtx.imageSmoothingQuality = 'high';
  pCtx.drawImage(fullCanvas, 0, 0, pw, ph);
  dwState.unmixPreviewSource = pCtx.getImageData(0, 0, pw, ph);
  fullCanvas.width = fullCanvas.height = 0;
  prevCanvas.width = prevCanvas.height = 0;
}

async function initDewatermarkFile(file) {
  const token = ++dwState.token;
  const bitmap = await createImageBitmap(file);
  let w = bitmap.width;
  let h = bitmap.height;
  try {
    const scale = Math.min(
      1,
      DEWATERMARK_MAX_SIDE / Math.max(w, h, 1),
      Math.sqrt(DEWATERMARK_MAX_PIXELS / Math.max(w * h, 1))
    );
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const ctx = tmp.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    tmp.width = tmp.height = 0;
    if (token !== dwState.token) return;

    dwState.width = w;
    dwState.height = h;
    dwState.originalRgba = new Uint8ClampedArray(imgData.data);
    dwState.currentRgba = new Uint8ClampedArray(imgData.data);
    dwState.imageUndo = [];
    dwState.maskUndo = [];
    dwState.comparing = false;

    const maskCanvas = $('dwMaskCanvas');
    maskCanvas.width = w;
    maskCanvas.height = h;
    maskCanvas.getContext('2d').clearRect(0, 0, w, h);

    buildUnmixPreviewSource();
    if (dwState.mode === 'unmix') {
      scheduleUnmixLivePreview();
    } else {
      renderDwBaseCanvas(dwState.currentRgba);
    }
    $('dwDimensions').textContent = `${w} × ${h} 像素`;
    updateDewatermarkButtons();
  } finally {
    bitmap.close();
  }
}

// ==================== 公共生命周期与事件绑定 ====================

export function clearImageEditors() {
  rotateState.token++;
  if (rotateState.previewBitmap) {
    rotateState.previewBitmap.close();
    rotateState.previewBitmap = null;
  }
  $('rotateCanvas').width = $('rotateCanvas').height = 0;
  $('rotatePanel').hidden = true;

  wmState.token++;
  if (wmState.previewBitmap) {
    wmState.previewBitmap.close();
    wmState.previewBitmap = null;
  }
  $('wmCanvas').width = $('wmCanvas').height = 0;
  $('watermarkPanel').hidden = true;

  dwState.token++;
  if (dwState.rafId) {
    cancelAnimationFrame(dwState.rafId);
    dwState.rafId = 0;
  }
  dwState.originalRgba = null;
  dwState.currentRgba = null;
  dwState.unmixPreviewSource = null;
  dwState.imageUndo = [];
  dwState.maskUndo = [];
  dwState.width = dwState.height = 0;
  $('dwBaseCanvas').width = $('dwBaseCanvas').height = 0;
  $('dwMaskCanvas').width = $('dwMaskCanvas').height = 0;
  $('dewatermarkPanel').hidden = true;
}

export function resetToolEditorDefaults(activeTool) {
  if (activeTool === 'rotate') {
    rotateState.quadrant = 0;
    rotateState.flipX = false;
    rotateState.fineDeg = 0;
    rotateState.edgeMode = 'crop';
    $('rotateFine').value = '0';
    $('rotateEdge').value = 'crop';
  } else if (activeTool === 'watermark') {
    $('wmType').value = wmState.wmType;
    $('wmLayout').value = wmState.layout;
    $('wmText').value = wmState.text;
    $('wmColor').value = wmState.color;
    $('wmFont').value = wmState.font;
    $('wmShadow').value = wmState.shadow;
    $('wmSize').value = String(wmState.sizePct);
    $('wmOpacity').value = String(wmState.opacity);
    $('wmAngle').value = String(wmState.angleDeg);
    $('wmGap').value = String(wmState.gapFactor);
    $('wmPreset').value = wmState.preset;
    syncWatermarkControlVisibility();
  } else if (activeTool === 'dewatermark') {
    dwState.mode = 'inpaint';
    dwState.tool = 'brush';
    $('dwMode').value = 'inpaint';
    $('dwBrush').value = String(dwState.brushSize);
    $('dwRadius').value = String(dwState.radius);
    $('dwTargetColor').value = dwState.targetColor;
    $('dwPaperColor').value = dwState.paperColor;
    $('dwTolerance').value = String(dwState.tolerance);
    $('dwProtect').value = String(dwState.protectDark);
    updateDewatermarkButtons();
  }
}

export async function showImageEditors(activeTool, items) {
  $('rotatePanel').hidden = activeTool !== 'rotate' || !items.length;
  $('watermarkPanel').hidden = activeTool !== 'watermark' || !items.length;
  $('dewatermarkPanel').hidden = activeTool !== 'dewatermark' || !items.length;
  if (!items.length) return;

  if (activeTool === 'rotate') {
    populateBatchInspect($('rotateInspect'), items, rotateState.previewIndex, idx => {
      setRotatePreviewItem(items, idx);
    });
    await setRotatePreviewItem(items, rotateState.previewIndex);
  } else if (activeTool === 'watermark') {
    populateBatchInspect($('wmInspect'), items, wmState.previewIndex, idx => {
      setWatermarkPreviewItem(items, idx);
    });
    await setWatermarkPreviewItem(items, wmState.previewIndex);
  } else if (activeTool === 'dewatermark') {
    await initDewatermarkFile(items[0].file);
  }
}

export function refreshImageEditorFormat(activeTool) {
  if (activeTool === 'rotate') drawRotatePreview();
  if (activeTool === 'watermark') drawWatermarkPreview();
}

export async function executeRotate(items, options) {
  const { quadrant, flipX, fineDeg, edgeMode } = rotateState;
  return processRotateBatch(items, {
    ...options,
    transform: { quadrant, flipX, fineDeg, edgeMode }
  });
}

export async function executeWatermark(items, options) {
  return processWatermarkBatch(items, {
    ...options,
    wmConfig: {
      ...wmState,
      opacity: wmState.opacity / 100
    },
    logoBitmap: wmState.logoBitmap
  });
}

export async function executeDewatermark(file, { format, quality, progress, signal }) {
  if (!dwState.currentRgba || !dwState.width) {
    throw new Error('图片尚未加载完成，请稍候重试。');
  }
  const ext = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' }[format] || 'png';
  let resultRgba;

  if (dwState.mode === 'inpaint') {
    const { mask, count } = extractCurrentMask();
    if (!count) {
      throw new Error('请先在上方图片中用「画笔涂抹」或「矩形框选」标记需要消除的水印区域。');
    }
    const rgbaCopy = new Uint8ClampedArray(dwState.currentRgba);
    resultRgba = await runDewatermarkWorker({
      type: 'inpaint',
      rgbaBuffer: rgbaCopy.buffer,
      maskBuffer: mask.buffer,
      width: dwState.width,
      height: dwState.height,
      radius: dwState.radius,
      expandPx: 2
    }, { signal, progress });
  } else {
    const rgbaCopy = new Uint8ClampedArray(dwState.currentRgba);
    resultRgba = await runDewatermarkWorker({
      type: 'unmix',
      rgbaBuffer: rgbaCopy.buffer,
      options: {
        targetColor: hexToRgbTuple(dwState.targetColor),
        paperColor: hexToRgbTuple(dwState.paperColor),
        tolerance: dwState.tolerance,
        protectDark: dwState.protectDark
      }
    }, { signal, progress });
  }

  signal?.throwIfAborted();
  // 将修复结果写回编辑器画布，支持用户直接在修复后的画面上继续局部精修或一键撤销
  dwState.imageUndo.push(new Uint8ClampedArray(dwState.currentRgba));
  if (dwState.imageUndo.length > 5) dwState.imageUndo.shift();
  dwState.currentRgba = resultRgba;
  dwState.maskUndo = [];
  clearDwMask(false);
  buildUnmixPreviewSource();
  renderDwBaseCanvas(dwState.currentRgba);
  updateDewatermarkButtons();

  const blob = await encodeRgbaImage(dwState.currentRgba, dwState.width, dwState.height, format, quality);
  return {
    blob,
    name: `${safeStem(file.name)}-clean.${ext}`
  };
}

export function bindImageEditorEvents(markDirty) {
  onDirtyCallback = markDirty;
  const dirty = () => onDirtyCallback?.();

  // ---- 旋转翻转控件 ----
  for (const btn of $('rotatePanel').querySelectorAll('[data-rot-action]')) {
    btn.onclick = () => {
      const action = btn.dataset.rotAction;
      if (action === 'reset') {
        rotateState.fineDeg = 0;
        $('rotateFine').value = '0';
      }
      const next = applyDihedralAction(rotateState, action);
      rotateState.quadrant = next.quadrant;
      rotateState.flipX = next.flipX;
      dirty();
      drawRotatePreview();
    };
  }
  $('rotateFine').oninput = () => {
    rotateState.fineDeg = Number($('rotateFine').value);
    dirty();
    drawRotatePreview();
  };
  $('rotateEdge').onchange = () => {
    rotateState.edgeMode = $('rotateEdge').value;
    dirty();
    drawRotatePreview();
  };

  // ---- 添加水印控件 ----
  $('wmType').onchange = () => {
    wmState.wmType = $('wmType').value;
    if (wmState.wmType === 'image' && wmState.sizePct < 8) {
      wmState.sizePct = 18;
      $('wmSize').value = '18';
    } else if (wmState.wmType === 'text' && wmState.sizePct > 15) {
      wmState.sizePct = 4.5;
      $('wmSize').value = '4.5';
    }
    dirty();
    syncWatermarkControlVisibility();
    drawWatermarkPreview();
  };
  $('wmLayout').onchange = () => {
    wmState.layout = $('wmLayout').value;
    if (wmState.layout === 'single' && wmState.angleDeg === -30) {
      wmState.angleDeg = 0;
      $('wmAngle').value = '0';
    } else if (wmState.layout === 'tile' && wmState.angleDeg === 0) {
      wmState.angleDeg = -30;
      $('wmAngle').value = '-30';
    }
    dirty();
    syncWatermarkControlVisibility();
    drawWatermarkPreview();
  };
  $('wmText').oninput = () => {
    wmState.text = $('wmText').value;
    dirty();
    drawWatermarkPreview();
  };
  $('wmColor').oninput = () => {
    wmState.color = $('wmColor').value;
    dirty();
    drawWatermarkPreview();
  };
  $('wmFont').onchange = () => {
    wmState.font = $('wmFont').value;
    dirty();
    drawWatermarkPreview();
  };
  $('wmShadow').onchange = () => {
    wmState.shadow = $('wmShadow').value;
    dirty();
    drawWatermarkPreview();
  };
  $('wmSize').oninput = () => {
    wmState.sizePct = Number($('wmSize').value);
    dirty();
    syncWatermarkControlVisibility();
    drawWatermarkPreview();
  };
  $('wmOpacity').oninput = () => {
    wmState.opacity = Number($('wmOpacity').value);
    dirty();
    syncWatermarkControlVisibility();
    drawWatermarkPreview();
  };
  $('wmAngle').oninput = () => {
    wmState.angleDeg = Number($('wmAngle').value);
    dirty();
    syncWatermarkControlVisibility();
    drawWatermarkPreview();
  };
  $('wmGap').oninput = () => {
    wmState.gapFactor = Number($('wmGap').value);
    dirty();
    syncWatermarkControlVisibility();
    drawWatermarkPreview();
  };
  $('wmPreset').onchange = () => {
    const key = $('wmPreset').value;
    wmState.preset = key;
    if (WATERMARK_PRESETS[key]) {
      [wmState.normX, wmState.normY] = WATERMARK_PRESETS[key];
    }
    dirty();
    drawWatermarkPreview();
  };
  $('wmLogoBtn').onclick = () => $('wmLogoInput').click();
  $('wmLogoInput').onchange = async () => {
    const file = $('wmLogoInput').files?.[0];
    $('wmLogoInput').value = '';
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file);
      if (wmState.logoBitmap) wmState.logoBitmap.close();
      wmState.logoBitmap = bmp;
      wmState.logoName = file.name;
      dirty();
      syncWatermarkControlVisibility();
      drawWatermarkPreview();
    } catch {
      $('wmLogoName').textContent = '无法解码该图片，请选择有效的 PNG / WebP / JPG / SVG 文件。';
    }
  };

  // 单处水印支持直接在预览画布上拖拽移动位置
  const wmCanvas = $('wmCanvas');
  wmCanvas.onpointerdown = event => {
    if (wmState.layout !== 'single' || event.button !== 0 || !event.isPrimary) return;
    wmCanvas.setPointerCapture(event.pointerId);
    const moveTo = e => {
      const rect = wmCanvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      wmState.normX = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
      wmState.normY = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));
      wmState.preset = 'custom';
      $('wmPreset').value = 'custom';
      dirty();
      drawWatermarkPreview();
    };
    moveTo(event);
    wmCanvas.onpointermove = e => {
      if (e.pointerId === event.pointerId) moveTo(e);
    };
    wmCanvas.onlostpointercapture = () => {
      wmCanvas.onpointermove = null;
    };
  };

  // ---- 去除水印控件 ----
  $('dwMode').onchange = () => {
    dwState.mode = $('dwMode').value;
    dirty();
    if (dwState.mode === 'unmix') {
      scheduleUnmixLivePreview();
    } else {
      renderDwBaseCanvas(dwState.currentRgba);
    }
    updateDewatermarkButtons();
  };
  for (const btn of $('dewatermarkPanel').querySelectorAll('[data-dw-tool]')) {
    btn.onclick = () => {
      dwState.tool = btn.dataset.dwTool;
      updateDewatermarkButtons();
    };
  }
  for (const btn of $('dewatermarkPanel').querySelectorAll('[data-dw-pick]')) {
    btn.onclick = () => {
      dwState.pickerTarget = btn.dataset.dwPick;
      updateDewatermarkButtons();
    };
  }
  $('dwBrush').oninput = () => {
    dwState.brushSize = Number($('dwBrush').value);
    updateDewatermarkButtons();
  };
  $('dwRadius').oninput = () => {
    dwState.radius = Number($('dwRadius').value);
    updateDewatermarkButtons();
  };
  $('dwTargetColor').oninput = () => {
    dwState.targetColor = $('dwTargetColor').value;
    dirty();
    scheduleUnmixLivePreview();
  };
  $('dwPaperColor').oninput = () => {
    dwState.paperColor = $('dwPaperColor').value;
    dirty();
    scheduleUnmixLivePreview();
  };
  $('dwTolerance').oninput = () => {
    dwState.tolerance = Number($('dwTolerance').value);
    dirty();
    updateDewatermarkButtons();
    scheduleUnmixLivePreview();
  };
  $('dwProtect').oninput = () => {
    dwState.protectDark = Number($('dwProtect').value);
    dirty();
    updateDewatermarkButtons();
    scheduleUnmixLivePreview();
  };

  $('dwUndoMask').onclick = () => {
    if (!dwState.maskUndo.length) return;
    const prev = dwState.maskUndo.pop();
    restoreMaskFromAlpha(prev);
    updateDewatermarkButtons();
  };
  $('dwClearMask').onclick = () => clearDwMask(true);
  $('dwUndoImage').onclick = () => {
    if (!dwState.imageUndo.length) return;
    dwState.currentRgba = dwState.imageUndo.pop();
    dwState.maskUndo = [];
    clearDwMask(false);
    buildUnmixPreviewSource();
    if (dwState.mode === 'unmix') scheduleUnmixLivePreview();
    else renderDwBaseCanvas(dwState.currentRgba);
    dirty();
    updateDewatermarkButtons();
  };
  $('dwResetImage').onclick = () => {
    if (!dwState.originalRgba) return;
    dwState.currentRgba = new Uint8ClampedArray(dwState.originalRgba);
    dwState.imageUndo = [];
    dwState.maskUndo = [];
    clearDwMask(false);
    buildUnmixPreviewSource();
    if (dwState.mode === 'unmix') scheduleUnmixLivePreview();
    else renderDwBaseCanvas(dwState.currentRgba);
    dirty();
    updateDewatermarkButtons();
  };

  const setCompare = on => {
    if (!dwState.originalRgba || dwState.comparing === on) return;
    dwState.comparing = on;
    if (on) {
      renderDwBaseCanvas(dwState.originalRgba);
    } else if (dwState.mode === 'unmix') {
      scheduleUnmixLivePreview();
    } else {
      renderDwBaseCanvas(dwState.currentRgba);
    }
    updateDewatermarkButtons();
  };
  $('dwCompare').onpointerdown = e => {
    $('dwCompare').setPointerCapture(e.pointerId);
    setCompare(true);
  };
  $('dwCompare').onlostpointercapture = () => setCompare(false);
  $('dwCompare').onpointerup = () => setCompare(false);

  // 画布交互：局部模式支持画笔涂抹 / 矩形框选 / 橡皮擦，底纹模式支持 3x3 邻域吸管取色
  const dwStage = $('dwStage');
  dwStage.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || !dwState.width) return;
    const baseRect = $('dwBaseCanvas').getBoundingClientRect();
    if (!baseRect.width || !baseRect.height) return;

    const toImgX = clientX => Math.max(0, Math.min(dwState.width - 1,
      Math.round((clientX - baseRect.left) / baseRect.width * dwState.width)));
    const toImgY = clientY => Math.max(0, Math.min(dwState.height - 1,
      Math.round((clientY - baseRect.top) / baseRect.height * dwState.height)));

    if (dwState.mode === 'unmix') {
      const ix = toImgX(event.clientX);
      const iy = toImgY(event.clientY);
      // 3x3 邻域平均采样原图颜色，减少压缩噪点干扰
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const py = Math.max(0, Math.min(dwState.height - 1, iy + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const px = Math.max(0, Math.min(dwState.width - 1, ix + dx));
          const off = (py * dwState.width + px) * 4;
          sr += dwState.currentRgba[off];
          sg += dwState.currentRgba[off + 1];
          sb += dwState.currentRgba[off + 2];
          cnt++;
        }
      }
      const hex = rgbTupleToHex([sr / cnt, sg / cnt, sb / cnt]);
      if (dwState.pickerTarget === 'paper') {
        dwState.paperColor = hex;
        $('dwPaperColor').value = hex;
      } else {
        dwState.targetColor = hex;
        $('dwTargetColor').value = hex;
      }
      dirty();
      scheduleUnmixLivePreview();
      return;
    }

    dwStage.setPointerCapture(event.pointerId);
    pushMaskUndo();
    const maskCanvas = $('dwMaskCanvas');
    const ctx = maskCanvas.getContext('2d');
    const scaleRatio = dwState.width / baseRect.width;

    if (dwState.tool === 'rect') {
      const startX = toImgX(event.clientX);
      const startY = toImgY(event.clientY);
      const box = $('dwRectBox');
      const updateBox = e => {
        const curX = toImgX(e.clientX);
        const curY = toImgY(e.clientY);
        const x = Math.min(startX, curX);
        const y = Math.min(startY, curY);
        const w = Math.max(1, Math.abs(curX - startX));
        const h = Math.max(1, Math.abs(curY - startY));
        box.hidden = false;
        Object.assign(box.style, {
          left: (x / dwState.width * 100) + '%',
          top: (y / dwState.height * 100) + '%',
          width: (w / dwState.width * 100) + '%',
          height: (h / dwState.height * 100) + '%'
        });
        return { x, y, w, h };
      };
      let lastRect = updateBox(event);
      dwStage.onpointermove = e => {
        if (e.pointerId === event.pointerId) lastRect = updateBox(e);
      };
      dwStage.onlostpointercapture = () => {
        dwStage.onpointermove = null;
        box.hidden = true;
        ctx.save();
        ctx.fillStyle = '#e03e2d';
        ctx.fillRect(lastRect.x, lastRect.y, lastRect.w, lastRect.h);
        ctx.restore();
        dirty();
        updateDewatermarkButtons();
      };
      return;
    }

    // 画笔涂抹或橡皮擦：按屏幕显示比例换算实际图像像素线宽，确保大图/小图视觉笔触粗细一致
    const strokeWidth = Math.max(2, dwState.brushSize * scaleRatio);
    let lastX = toImgX(event.clientX);
    let lastY = toImgY(event.clientY);

    const drawSegment = (nx, ny) => {
      ctx.save();
      ctx.globalCompositeOperation = dwState.tool === 'eraser' ? 'destination-out' : 'source-over';
      ctx.strokeStyle = '#e03e2d';
      ctx.fillStyle = '#e03e2d';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = strokeWidth;
      ctx.beginPath();
      ctx.moveTo(lastX, lastY);
      ctx.lineTo(nx === lastX && ny === lastY ? nx + 0.01 : nx, ny);
      ctx.stroke();
      ctx.restore();
      lastX = nx;
      lastY = ny;
    };

    drawSegment(lastX, lastY);
    dwStage.onpointermove = e => {
      if (e.pointerId !== event.pointerId) return;
      drawSegment(toImgX(e.clientX), toImgY(e.clientY));
    };
    dwStage.onlostpointercapture = () => {
      dwStage.onpointermove = null;
      dirty();
      updateDewatermarkButtons();
    };
  };
}
