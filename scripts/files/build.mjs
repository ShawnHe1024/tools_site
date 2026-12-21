// 固定版本见 package-lock.json。Pages 直接发布这些文件，无需在线构建。
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const out = '../../sites/files/vendor';
mkdirSync(out + '/pdfjs/wasm', { recursive: true });
for (const [name, entry] of Object.entries({
  'word': 'export { renderAsync } from "docx-preview"',
  'exifreader': 'export { load } from "exifreader"',
  'jszip': 'export { default } from "jszip"',
  'zip': 'export { Zip, ZipPassThrough } from "fflate"',
  'pdf-lib': 'export { PDFDocument, PDFName, PDFRawStream, PDFRef, PDFArray, PDFDict } from "pdf-lib"',
  'pdf-docx': 'export { Document, ImageRun, Packer, Paragraph } from "docx"'
})) {
  await build({
    stdin: { contents: entry, resolveDir: process.cwd() },
    bundle: true, format: 'esm', minify: true, legalComments: 'eof',
    outfile: out + '/' + name + '.js'
  });
}

const pdf = 'node_modules/pdfjs-dist/';
for (const dir of ['cmaps', 'standard_fonts']) {
  cpSync(pdf + dir, out + '/pdfjs/' + dir, { recursive: true });
}
for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  cpSync(pdf + 'build/' + file, out + '/pdfjs/' + file);
}
for (const file of ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js',
  'LICENSE_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_JBIG2', 'LICENSE_PDFJS_OPENJPEG']) {
  cpSync(pdf + 'wasm/' + file, out + '/pdfjs/wasm/' + file);
}
cpSync(pdf + 'LICENSE', out + '/pdfjs/LICENSE');
cpSync('node_modules/mediabunny/dist/bundles/mediabunny.min.mjs', out + '/mediabunny.min.mjs');
cpSync('node_modules/mediabunny/LICENSE', out + '/mediabunny.LICENSE.txt');
cpSync('node_modules/exifreader/LICENSE', out + '/exifreader.LICENSE.txt');

const licenses = [
  'docx-preview/LICENSE', 'jszip/LICENSE.markdown', 'docx/LICENSE', 'fflate/LICENSE', 'nanoid/LICENSE',
  'pdf-lib/LICENSE.md',
  '@pdf-lib/standard-fonts/LICENSE.md', '@pdf-lib/upng/LICENSE', 'pako/LICENSE',
  'tslib/CopyrightNotice.txt', 'tslib/LICENSE.txt'
];
writeFileSync(out + '/documents.LICENSE.txt', licenses.map(file => {
  const license = readFileSync('node_modules/' + file, 'utf8');
  return file + '\n' + license.trimEnd().replace(/[ \t\r]+$/gm, '');
}).join('\n\n') + '\n');
