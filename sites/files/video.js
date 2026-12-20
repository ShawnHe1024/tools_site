export const memoryLimit = 500 * 1024 * 1024;

export async function compressVideo(file, { quality, maxHeight, signal, progress, saving }) {
  let handle;
  if (file.size > memoryLimit) {
    if (!window.showSaveFilePicker) {
      throw new Error('大视频需要直接写入本地文件。请用桌面版 Chrome 或 Edge 通过 HTTPS 打开。');
    }
    handle = await window.showSaveFilePicker({
      suggestedName: file.name.replace(/\.[^.]+$/, '') + '-' + maxHeight + 'p.mp4',
      types: [{ description: 'MP4 视频', accept: { 'video/mp4': ['.mp4'] } }],
      excludeAcceptAllOption: true
    });
    const destination = await handle.getFile();
    if (destination.name.toLowerCase() === file.name.toLowerCase() && destination.size === file.size) {
      throw new Error('请选择与原视频不同的文件名，避免覆盖原件。');
    }
  }
  signal.throwIfAborted();
  const start = performance.now();
  const worker = new Worker(new URL('./video-worker.js', import.meta.url), { type: 'module' });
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
      worker.postMessage({ file, quality, maxHeight, handle });
    });
    return { output, elapsed: (performance.now() - start) / 1000 };
  } finally {
    signal.removeEventListener('abort', cancel);
    worker.terminate();
  }
}
