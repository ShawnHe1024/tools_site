import { runVideo } from './video.js?v=2';

export async function extract(file, options = { signal: new AbortController().signal }) {
  const { output } = await runVideo({ type: 'extract', file }, options);
  return output;
}

export async function write(file, fields, options) {
  const { output } = await runVideo({ type: 'metadata', file, fields }, options, { suggestedName: options.name });
  return output;
}
