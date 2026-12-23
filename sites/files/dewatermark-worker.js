import { inpaintTelea, unmixDocumentWatermark } from './dewatermark-core.js?v=7';

let cancelled = false;

self.onmessage = ({ data }) => {
  if (data.type === 'cancel') {
    cancelled = true;
    return;
  }
  if (data.type === 'inpaint') {
    cancelled = false;
    try {
      const rgba = new Uint8ClampedArray(data.rgbaBuffer);
      const mask = new Uint8Array(data.maskBuffer);
      const result = inpaintTelea(rgba, data.width, data.height, mask, {
        radius: data.radius,
        expandPx: data.expandPx,
        isCancelled: () => cancelled,
        onProgress: fraction => self.postMessage({ type: 'progress', fraction })
      });
      if (!result || cancelled) return;
      self.postMessage({ type: 'done', buffer: result.buffer }, [result.buffer]);
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message || '去水印处理失败。' });
    }
    return;
  }
  if (data.type === 'unmix') {
    cancelled = false;
    try {
      const rgba = new Uint8ClampedArray(data.rgbaBuffer);
      const result = unmixDocumentWatermark(rgba, data.options);
      self.postMessage({ type: 'done', buffer: result.buffer }, [result.buffer]);
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message || '底纹去除失败。' });
    }
  }
};
