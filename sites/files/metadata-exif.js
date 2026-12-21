// EXIF 中可写的三个 TIFF 目录。保留其他字段的原始偏移，尤其是厂商 MakerNote 和缩略图。
const primary = {
  imageDescription: 0x010e, make: 0x010f, model: 0x0110, software: 0x0131,
  modified: 0x0132, artist: 0x013b, exifCopyright: 0x8298
};
const camera = {
  exposureTime: 0x829a, fNumber: 0x829d, iso: 0x8827, taken: 0x9003, digitized: 0x9004,
  focalLength: 0x920a, serialNumber: 0xa431, lensMake: 0xa433, lensModel: 0xa434, lensSerialNumber: 0xa435
};
const widths = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
widths[129] = 1; // Exif 3.0 UTF-8
const encoder = new TextEncoder();

function invalid() {
  throw new Error('EXIF 目录格式异常，无法安全修改。');
}

function dateText(text) {
  const value = text.replace(' ', 'T');
  const date = new Date(value + 'Z');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(value) || !Number.isFinite(+date) || date.toISOString().slice(0, 19) !== value) {
    throw new Error('EXIF 时间应为有效的年-月-日 时:分:秒。');
  }
  return value.replaceAll('-', ':').replace('T', ' ');
}

function fraction(text) {
  if (/^\d+\/\d+$/.test(text)) {
    const values = text.split('/').map(Number);
    if (values.every(n => n > 0 && n <= 0xffffffff)) return values;
  }
  const value = Number(text);
  let scale = 1;
  while (scale < 1e9 && value * scale * 10 <= 0xffffffff && !Number.isInteger(value * scale)) scale *= 10;
  const n = Math.round(value * scale);
  if (!(n > 0 && n <= 0xffffffff)) throw new Error('快门、光圈和焦距应为正数，快门也可填写 1/125。');
  return [n, scale];
}

export function editExif(original, changes) {
  const source = original || new Uint8Array([73, 73, 42, 0, 0, 0, 0, 0]);
  if (source.length < 8 || source[0] !== source[1] || ![73, 77].includes(source[0])) invalid();
  const little = source[0] === 73;
  const input = new DataView(source.buffer, source.byteOffset, source.length);
  const u16 = offset => input.getUint16(offset, little);
  const u32 = offset => input.getUint32(offset, little);
  if (u16(2) !== 42) invalid();

  const regions = [];
  function readDirectory(offset, writable) {
    const entries = new Map();
    if (!offset) return { entries, next: 0 };
    if (offset < 8 || offset + 2 > source.length) invalid();
    const end = offset + 6 + u16(offset) * 12;
    if (end > source.length) invalid();
    regions.push({ start: offset, end, clear: true, directory: true });
    for (let p = offset + 2; p < end - 4; p += 12) {
      const tag = u16(p), type = u16(p + 2), length = widths[type] * u32(p + 4);
      const start = length > 4 ? u32(p + 8) : p + 8;
      if (entries.has(tag) || !widths[type] || start < 8 || start + length > source.length) invalid();
      const external = length > 4;
      const clear = !writable || writable.includes(tag);
      if (external) regions.push({ start, end: start + length, clear });
      entries.set(tag, {
        type, bytes: source.subarray(start, start + length),
        offset: external && !clear ? start : 0
      });
    }
    return { entries, next: u32(end - 4) };
  }

  const root = readDirectory(u32(4), Object.values(primary));
  function child(tag, writable) {
    const entry = root.entries.get(tag);
    if (entry && (![4, 13].includes(entry.type) || entry.bytes.length !== 4)) invalid();
    return readDirectory(entry ? u32(entry.bytes.byteOffset - source.byteOffset) : 0, writable);
  }
  const exif = child(0x8769, Object.values(camera));
  const gps = child(0x8825);

  // 清空被替换的旧目录和原始值。重用尾部空间，避免反复编辑时持续增大。
  const base = new Uint8Array(source);
  let length = base.length;
  regions.sort((a, b) => b.start - a.start || a.clear - b.clear);
  for (const [i, part] of regions.entries()) {
    const prev = regions[i - 1];
    if (prev && part.end > prev.start) {
      if (part.directory || prev.directory || part.start !== prev.start || part.end !== prev.end) invalid();
      continue; // 两个字段可共用同一段数据，仍在使用的优先保留。
    }
    if (!part.clear) continue;
    base.fill(0, part.start, part.end);
    if (part.end === length || (part.end === length - 1 && !base[part.end])) length = part.start;
  }

  const ascii = text => ({ type: 2, bytes: encoder.encode(text + '\0') });
  const byte = (...values) => ({ type: 1, bytes: new Uint8Array(values) });
  function rational(...values) {
    const data = new DataView(new ArrayBuffer(values.length * 4));
    values.forEach((n, i) => data.setUint32(4 * i, n, little));
    return { type: 5, bytes: new Uint8Array(data.buffer) };
  }

  for (const [dir, keys] of [[root, primary], [exif, camera]]) {
    for (const [key, tag] of Object.entries(keys)) {
      if (!Object.hasOwn(changes, key)) continue;
      const value = changes[key];
      if (!value) dir.entries.delete(tag);
      else if (key === 'iso') {
        const iso = Number(value);
        if (!Number.isInteger(iso) || iso < 1 || iso > 65535) throw new Error('ISO 应为 1 至 65535 的整数。');
        dir.entries.set(tag, { type: 3, bytes: new Uint8Array(little ? [iso, iso >> 8] : [iso >> 8, iso]) });
      } else if (['exposureTime', 'fNumber', 'focalLength'].includes(key)) {
        dir.entries.set(tag, rational(...fraction(value)));
      } else {
        const date = ['modified', 'taken', 'digitized'].includes(key);
        if (value.includes('\0')) throw new Error('EXIF 文字不能包含空字符。');
        dir.entries.set(tag, ascii(date ? dateText(value) : value));
      }
    }
  }

  const loc = gps.entries;
  if ('latitude' in changes || 'longitude' in changes) {
    if (changes.latitude === '' && changes.longitude === '') loc.clear();
    else {
      for (const [tag, key, positive, negative, max] of [
        [1, 'latitude', 'N', 'S', 90], [3, 'longitude', 'E', 'W', 180]
      ]) {
        const value = Number(changes[key]);
        if (!changes[key]?.trim() || !(Math.abs(value) <= max)) throw new Error('请填写有效的纬度和经度。');
        const units = Math.round(Math.abs(value) * 3_600_000_000);
        loc.set(tag, ascii(value < 0 ? negative : positive));
        loc.set(tag + 1, rational(Math.floor(units / 3_600_000_000), 1,
          Math.floor(units / 60_000_000) % 60, 1, units % 60_000_000, 1_000_000));
      }
    }
  }
  if ('altitude' in changes) {
    if (changes.altitude === '') {
      loc.delete(5);
      loc.delete(6);
    } else {
      const altitude = Number(changes.altitude);
      if (!Number.isFinite(altitude)) throw new Error('请填写有效的海拔。');
      loc.set(5, byte(altitude < 0 ? 1 : 0));
      loc.set(6, altitude ? rational(...fraction(Math.abs(altitude))) : rational(0, 1));
    }
  }
  if (loc.size === 1 && loc.has(0)) loc.clear();
  if (loc.size && !loc.has(0)) loc.set(0, byte(2, 3, 0, 0));

  const dirs = [root];
  for (const [tag, dir] of [[0x8769, exif], [0x8825, gps]]) {
    if (dir.entries.size) {
      root.entries.set(tag, { type: 4, bytes: new Uint8Array(4), dir });
      dirs.push(dir);
    } else root.entries.delete(tag);
  }
  if (!root.entries.size && !root.next) return null;

  // 从原有保留区域末尾起，先排目录，再排需要重写的值。TIFF 偏移按偶数字节对齐。
  length += length % 2;
  for (const dir of dirs) {
    if (dir.entries.size > 65535) invalid();
    dir.offset = length;
    length += 6 + 12 * dir.entries.size;
  }
  const start = dirs[0].offset;
  for (const dir of dirs) {
    for (const entry of dir.entries.values()) {
      if (entry.bytes.length <= 4 || entry.offset) continue;
      entry.offset = length;
      length += entry.bytes.length + entry.bytes.length % 2;
    }
  }
  // 防止异常条目重复引用大块数据，在重排时展开成超出图片上限的缓冲区。
  if (length > 50 * 1024 * 1024) invalid();
  const result = new Uint8Array(length);
  result.set(base.subarray(0, start));
  const out = new DataView(result.buffer);
  out.setUint32(4, start, little);
  for (const dir of dirs) {
    let p = dir.offset;
    out.setUint16(p, dir.entries.size, little);
    p += 2;
    for (const [tag, entry] of [...dir.entries].sort(([a], [b]) => a - b)) {
      const { type, bytes, offset } = entry;
      out.setUint16(p, tag, little);
      out.setUint16(p + 2, type, little);
      out.setUint32(p + 4, bytes.length / widths[type], little);
      if (entry.dir) out.setUint32(p + 8, entry.dir.offset, little);
      else if (offset) {
        out.setUint32(p + 8, offset, little);
        if (offset >= start) result.set(bytes, offset);
      } else result.set(bytes, p + 8);
      p += 12;
    }
    out.setUint32(p, dir.next, little);
  }
  return result;
}
