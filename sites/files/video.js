export const memoryLimit = 500 * 1024 * 1024;

export function compressVideo(file, options) {
  const { quality, maxHeight } = options;
  return runVideo({ type: 'compress', file, quality, maxHeight }, options, {
    suggestedName: file.name.replace(/\.[^.]+$/, '') + '-' + maxHeight + 'p.mp4',
    types: [{ description: 'MP4 视频', accept: { 'video/mp4': ['.mp4'] } }],
    excludeAcceptAllOption: true
  });
}

export async function runVideo(request, { signal, progress, saving }, saveOptions) {
  const { file } = request;
  signal.throwIfAborted();
  let handle;
  if (saveOptions && file.size > memoryLimit) {
    if (!window.showSaveFilePicker) {
      throw new Error('大视频需要直接写入本地文件。请用桌面版 Chrome 或 Edge 通过 HTTPS 打开。');
    }
    handle = await window.showSaveFilePicker(saveOptions);
    const destination = await handle.getFile();
    if (destination.name.toLowerCase() === file.name.toLowerCase() && destination.size === file.size) {
      throw new Error('请选择与原视频不同的文件名，避免覆盖原件。');
    }
  }
  signal.throwIfAborted();
  const start = performance.now();
  const worker = new Worker(new URL('./video-worker.js?v=2', import.meta.url), { type: 'module' });
  const cancel = () => worker.postMessage({ type: 'cancel' });
  signal.addEventListener('abort', cancel);
  try {
    const output = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.type === 'done') resolve(data.output);
        if (data.type === 'error') reject(new Error(data.message));
        if (data.type === 'saving') saving();
        if (data.type === 'progress') {
          progress(data.fraction, data.seconds, (performance.now() - start) / 1000);
        }
      };
      worker.onerror = event => reject(new Error(event.message || '视频处理线程无法启动。'));
      worker.postMessage({ ...request, handle });
    });
    signal.throwIfAborted();
    return { output, elapsed: (performance.now() - start) / 1000 };
  } finally {
    signal.removeEventListener('abort', cancel);
    worker.terminate();
  }
}
