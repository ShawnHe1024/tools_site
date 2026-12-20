import {
  BlobSource, BufferTarget, StreamTarget, Conversion, Input, Output, Mp4OutputFormat, Quality,
  MP4, QTFF, WEBM, MATROSKA
} from './vendor/mediabunny.min.mjs';

const controller = new AbortController();
const { signal } = controller;

async function compressVideo({ file, handle, quality, maxHeight }) {
  signal.throwIfAborted();
  if (!self.VideoEncoder || !self.VideoDecoder) {
    throw new Error('视频压缩需要 WebCodecs，请用新版 Chrome 或 Edge 通过 HTTPS 打开。');
  }
  const input = new Input({ formats: [MP4, QTFF, WEBM, MATROSKA], source: new BlobSource(file) });
  let disk;
  try {
    if (!await input.canRead() || !await input.getPrimaryVideoTrack()) {
      throw new Error('未读到视频画面，请检查文件格式和内容。');
    }
    // Mediabunny 取消转码时也会关闭目标流。这里只转发分块写入，
    // 让 MP4 能按位置回写文件头，同时把最终提交留到转码成功后。
    const target = handle
      ? new StreamTarget(new WritableStream({ write: chunk => disk.write(chunk) }),
        { chunked: true, chunkSize: 2 * 1024 * 1024 })
      : new BufferTarget();
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: new Mp4OutputFormat({ fastStart: false }), target }),
      video: async track => {
        const sourceHeight = await track.getDisplayHeight();
        const height = Math.min(sourceHeight, maxHeight);
        const width = await track.getDisplayWidth() * height / sourceHeight;
        // 按缩放后像素数估算目标码率，已有平均码率时也将其纳入上限。
        const rate = await track.getAverageBitrate();
        const budget = width * height * 3 * quality ** 2;
        const bitrate = Math.round(rate ? Math.min(budget, rate * quality) : budget);
        return { codec: 'avc', height, quality: new Quality({ bitrate }) };
      },
      audio: { codec: 'aac' },
      showWarnings: false
    });
    signal.throwIfAborted();
    if (conversion.discardedTracks.some(({ track }) => track.isAudioTrack())) {
      throw new Error('浏览器无法保留所有音轨，已停止以免丢失声音。请尝试 AAC 音轨的视频。');
    }
    if (!conversion.isValid || conversion.discardedTracks.some(({ track }) => track.isVideoTrack())) {
      throw new Error('浏览器无法解码此视频或编码 H.264，请换用支持该编码的浏览器。');
    }

    if (handle) disk = await handle.createWritable();
    signal.throwIfAborted();
    let last = -Infinity;
    conversion.onProgress = (fraction, seconds) => {
      if (performance.now() - last < 200) return;
      last = performance.now();
      self.postMessage({ type: 'progress', fraction, seconds });
    };
    let stopping;
    signal.addEventListener('abort', () => { stopping = conversion.cancel(); }, { once: true });
    try {
      await conversion.execute();
    } finally {
      if (stopping) await stopping;
    }
    signal.throwIfAborted();
    if (!handle) return new Blob([target.buffer], { type: 'video/mp4' });
    self.postMessage({ type: 'saving' });
    await disk.close();
    disk = null;
    return handle.getFile();
  } finally {
    input.dispose();
    if (disk) await disk.abort();
  }
}

self.onmessage = async ({ data }) => {
  if (data.type === 'cancel') {
    controller.abort();
    return;
  }
  try {
    const output = await compressVideo(data);
    self.postMessage({ type: 'done', output });
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message });
  }
};
