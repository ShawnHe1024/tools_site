import { runVideo } from './video.js?v=4';

export async function extract(file, options = { signal: new AbortController().signal }) {
  const { output } = await runVideo({ type: 'extract', file }, options);
  for (const key of ['latitude', 'longitude', 'altitude']) {
    if (output.fields[key]) output.fields[key] = Number(output.fields[key]).toFixed(7).replace(/\.?0+$/, '');
  }
  return output;
}

export async function write(file, fields, options) {
  if (fields?.altitude && !fields.latitude) throw new Error('写入视频海拔时请同时填写纬度和经度。');
  const { output } = await runVideo({ type: 'metadata', file, fields }, options, { suggestedName: options.name });
  return output;
}
