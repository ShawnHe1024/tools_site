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

// 首两项分别是 QuickTime Keys 和 WebM/MKV 的写入键，后续为其他常见的读取键。
const keys = {
  location: ['com.apple.quicktime.location.name', 'RECORDING_LOCATION', 'location.name', 'LOCATION_NAME'],
  make: ['com.apple.quicktime.make', 'MAKE', 'make', '©mak'],
  model: ['com.apple.quicktime.model', 'MODEL', 'model', '©mod'],
  software: ['com.apple.quicktime.software', 'SOFTWARE', 'software', '©swr', '©too', 'encoder', 'ENCODER'],
  copyright: ['copyright', 'COPYRIGHT', 'com.apple.quicktime.copyright', '©cpy', 'cprt']
};
const isoKey = 'com.apple.quicktime.location.ISO6709';
const isoCoordinates = /^([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?(?:CRS[^/]*)?\/?$/;

function readFields(tags) {
  const raw = tags.raw ?? {};
  const text = (...names) => names.map(name => raw[name]).find(v => typeof v === 'string') ?? '';
  const fields = {
    title: tags.title ?? '', author: tags.artist ?? '', description: tags.description ?? '',
    comment: tags.comment ?? '', album: tags.album ?? '', genre: tags.genre ?? '',
    created: tags.creationTime?.toISOString() ?? '', latitude: '', longitude: '', altitude: ''
  };
  for (const [key, names] of Object.entries(keys)) fields[key] = text(...names);

  const place = text('LOCATION', 'location', 'location-eng');
  const match = isoCoordinates.exec(text(isoKey, 'location.ISO6709', '©xyz', '@xyz')) || isoCoordinates.exec(place);
  if (match) {
    fields.latitude = String(Number(match[1]));
    fields.longitude = String(Number(match[2]));
    if (match[3]) fields.altitude = String(Number(match[3]));
  }
  if (place && !isoCoordinates.test(place)) fields.location ||= place;

  // 3GPP loci 用 16.16 定点数存储经度、纬度和海拔，优先采用精度更高的 ISO 6709。
  const loci = raw.loci;
  if (loci instanceof Uint8Array) {
    const offset = loci.indexOf(0, 6) + 2;
    if (offset >= 8 && offset + 12 <= loci.length) {
      const view = new DataView(loci.buffer, loci.byteOffset + offset, 12);
      fields.location ||= new TextDecoder().decode(loci.subarray(6, offset - 2));
      raw.loci = { 经度: view.getInt32(0) / 65536, 纬度: view.getInt32(4) / 65536, 海拔: view.getInt32(8) / 65536 };
      if (!match) {
        fields.longitude = String(raw.loci.经度);
        fields.latitude = String(raw.loci.纬度);
        fields.altitude = String(raw.loci.海拔);
      }
    }
  }
  return fields;
}

function writeTags(original, changes, quickTime) {
  // 仅回写可识别的字段，避免 raw 中的旧定位覆盖修改或在删除后残留。
  const fields = { ...readFields(original), ...changes };
  const raw = {};
  for (const [key, names] of Object.entries(keys)) {
    if (fields[key]) raw[names[quickTime ? 0 : 1]] = fields[key];
  }
  if (fields.latitude) {
    // ISO 6709 的十进制度数按纬度两位、经度三位补零。缺失海拔与海拔为零有区别。
    const signed = (v, width) => (v < 0 ? '-' : '+') + Math.abs(v).toFixed(7).padStart(width + 8, '0');
    const altitude = fields.altitude ? signed(fields.altitude, 1) : '';
    raw[quickTime ? isoKey : 'LOCATION'] = signed(fields.latitude, 2) + signed(fields.longitude, 3) + altitude + '/';
  }
  const creationTime = fields.created ? new Date(fields.created.replace(' ', 'T')) : null;
  if (creationTime && !Number.isFinite(creationTime.getTime())) throw new Error('视频创建时间格式不正确。');
  return {
    ...original, raw, creationTime,
    title: fields.title || undefined, artist: fields.author || undefined,
    description: fields.description || undefined, comment: fields.comment || undefined,
    album: fields.album || undefined, genre: fields.genre || undefined
  };
}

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
  const fields = readFields(tags);
  // 附件及封面只列出属性和体积，避免把二进制数据展开成巨大的 JSON。
  const summary = JSON.stringify(tags, (key, value) =>
    value instanceof Uint8Array ? value.byteLength + ' 字节' : value);
  return {
    fields,
    details: {
      容器: format.name, '时长（秒）': await input.getDurationFromMetadata(),
      轨道: tracks, 标签: JSON.parse(summary)
    },
    readOnly
  };
}

async function remux(input, target, fields, format, onMoov) {
  const quickTime = format === MP4 || format === QTFF;
  const Format = format === MP4 ? Mp4OutputFormat : MovOutputFormat;
  const outputFormat = quickTime && fields
    ? new Format({ fastStart: false, metadataFormat: 'mdta', onMoov }) : formats.get(format);
  const output = new Output({ format: outputFormat, target });
  const tags = fields ? writeTags(await input.getMetadataTags(), fields, quickTime) : { creationTime: null };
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
    // Mediabunny 1.66.8 将无版本头的 Apple Keys 放进 moov/udta/meta。
    // 把外层 udta 头改为空 free，使 meta 位于 moov 下，供 QuickTime 和 ExifTool 直接读取。
    let userData;
    const onMoov = (data, start) => {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let at = 8; at + 8 <= data.length; at += view.getUint32(at)) {
        if (view.getUint32(at + 4) === 0x75647461) {
          userData = start + at;
          return;
        }
      }
    };
    const conversion = type === 'metadata' ? await remux(input, target, fields, format, onMoov) : await Conversion.init({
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
    if (userData !== undefined) {
      const free = new Uint8Array([0, 0, 0, 8, 102, 114, 101, 101]);
      if (handle) await disk.write({ type: 'write', position: userData, data: free });
      else new Uint8Array(target.buffer).set(free, userData);
    }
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
