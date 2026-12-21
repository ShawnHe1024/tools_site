import {
  BlobSource, BufferTarget, StreamTarget, Conversion, Input, Output, Mp4OutputFormat, Quality,
  MovOutputFormat, WebMOutputFormat, MkvOutputFormat, MP4, QTFF, WEBM, MATROSKA
} from './vendor/mediabunny.min.mjs';

const controller = new AbortController();
const { signal } = controller;

const formats = new Map([
  [MP4, new Mp4OutputFormat({ fastStart: false })],
  [QTFF, new MovOutputFormat({ fastStart: false, metadataFormat: 'mdir' })],
  [WEBM, new WebMOutputFormat()],
  [MATROSKA, new MkvOutputFormat()]
]);

async function extractMetadata(input, format, readOnly) {
  const tags = await input.getMetadataTags();
  const codecs = formats.get(format).getSupportedCodecs();
  const tracks = [];
  for (const track of await input.getTracks()) {
    const codec = await track.getCodec();
    if (!codecs.includes(codec)) readOnly = '有音视频轨道无法原样复制，仅支持提取。';
    const details = {
      类型: track.isVideoTrack() ? '视频' : '音频', 编码: codec, 名称: await track.getName(),
      语言: await track.getLanguageCode()
    };
    if (track.isVideoTrack()) {
      details.显示尺寸 = await track.getDisplayWidth() + ' × ' + await track.getDisplayHeight();
      details.旋转角度 = await track.getRotation();
    }
    tracks.push(details);
  }
  // MP4 的 3GPP loci 在地名和角色之后用 16.16 定点数存经度、纬度和海拔。
  const loci = tags.raw?.loci;
  if (loci instanceof Uint8Array) {
    const offset = loci.indexOf(0, 6) + 2;
    if (offset >= 8 && offset + 12 <= loci.length) {
      const view = new DataView(loci.buffer, loci.byteOffset + offset, 12);
      tags.raw.loci = {
        经度: view.getInt32(0) / 65536, 纬度: view.getInt32(4) / 65536, 海拔: view.getInt32(8) / 65536
      };
    }
  }
  // 附件及封面只列出属性和体积，避免把二进制数据展开成巨大的 JSON。
  const summary = JSON.stringify(tags, (key, value) =>
    value instanceof Uint8Array ? value.byteLength + ' 字节' : value);
  return {
    fields: {
      title: tags.title ?? '', author: tags.artist ?? '',
      description: tags.description ?? '', comment: tags.comment ?? ''
    },
    details: {
      容器: format.name, '时长（秒）': await input.getDurationFromMetadata(),
      轨道: tracks, 标签: JSON.parse(summary)
    },
    readOnly
  };
}

async function remux(input, target, fields, format) {
  const output = new Output({ format, target });
  let tags = { creationTime: null };
  if (fields) {
    // 不回填 raw，避免把已删除或修改过的标签以旧值写回。
    const original = await input.getMetadataTags();
    tags = {
      ...original, raw: undefined, creationTime: original.creationTime ?? null,
      title: fields.title || undefined, artist: fields.author || undefined,
      description: fields.description || undefined, comment: fields.comment || undefined
    };
    // 使用和 FFmpeg 兼容的 desc 字段，避免说明与备注都被读成 comment。
    if (fields.description && (format instanceof Mp4OutputFormat || format instanceof MovOutputFormat)) {
      tags.raw = { desc: fields.description };
      delete tags.description;
    }
  }
  const conversion = await Conversion.init({
    input, output, tags, copy: { mode: 'forced' }, showWarnings: false
  });
  if (!conversion.isValid || conversion.discardedTracks.length) {
    throw new Error('无法原样复制全部音视频轨道，已停止处理。');
  }
  if (!fields) {
    for (const track of output.tracks) delete track.metadata.name;
  }
  return conversion;
}

async function processVideo({ type, file, handle, quality, maxHeight, fields }) {
  signal.throwIfAborted();
  if (type === 'compress' && (!self.VideoEncoder || !self.VideoDecoder)) {
    throw new Error('视频压缩需要 WebCodecs，请用新版 Chrome 或 Edge 通过 HTTPS 打开。');
  }
  const input = new Input({ formats: [...formats.keys()], source: new BlobSource(file) });
  let disk;
  try {
    if (!await input.canRead() || !await input.getPrimaryVideoTrack()) {
      throw new Error('未读到视频画面，请检查文件格式和内容。');
    }
    const format = await input.getFormat();
    const outputFormat = formats.get(format);
    if (type !== 'compress') {
      const ext = outputFormat.fileExtension;
      const name = file.name.toLowerCase().replace(/\.m4v$/, '.mp4');
      const mismatch = name.endsWith(ext) ? undefined : '扩展名与容器不符，请改为 ' + ext + ' 后重新选择。';
      if (type === 'extract') return await extractMetadata(input, format, mismatch);
      if (mismatch) throw new Error(mismatch);
    }
    // Mediabunny 取消转码时也会关闭目标流。这里只转发分块写入，
    // 让 MP4 能按位置回写文件头，同时把最终提交留到转码成功后。
    const target = handle
      ? new StreamTarget(new WritableStream({ write: chunk => disk.write(chunk) }),
        { chunked: true, chunkSize: 2 * 1024 * 1024 })
      : new BufferTarget();
    const conversion = type === 'metadata' ? await remux(input, target, fields, outputFormat) : await Conversion.init({
      input,
      output: new Output({ format: formats.get(MP4), target }),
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
    if (!handle) return new Blob([target.buffer], { type: conversion.output.format.mimeType });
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
    const output = await processVideo(data);
    self.postMessage({ type: 'done', output });
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message });
  }
};
