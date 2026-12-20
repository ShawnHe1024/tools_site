import {
  BlobSource, BufferTarget, Conversion, Input, Output, Mp4OutputFormat, Quality,
  MP4, QTFF, WEBM, MATROSKA
} from './vendor/mediabunny.min.mjs';

export async function compressVideo(file, { quality, maxHeight, progress, signal }) {
  signal.throwIfAborted();
  if (!window.VideoEncoder || !window.VideoDecoder) {
    throw new Error('视频压缩需要 WebCodecs，请用新版 Chrome 或 Edge 通过 HTTPS 打开。');
  }
  const input = new Input({ formats: [MP4, QTFF, WEBM, MATROSKA], source: new BlobSource(file) });
  try {
    if (!await input.canRead() || !await input.getPrimaryVideoTrack()) {
      throw new Error('未读到视频画面，请检查文件格式和内容。');
    }
    const target = new BufferTarget();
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

    conversion.onProgress = progress;
    const cancel = () => conversion.cancel();
    signal.addEventListener('abort', cancel);
    try {
      await conversion.execute();
    } finally {
      signal.removeEventListener('abort', cancel);
      signal.throwIfAborted();
    }
    return new Blob([target.buffer], { type: 'video/mp4' });
  } finally {
    input.dispose();
  }
}
