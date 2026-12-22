// 固定版本见 package-lock.json。Pages 直接发布这些文件，无需在线构建。
import { build } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const out = '../../sites/tools/vendor';
mkdirSync(out + '/fonts', { recursive: true });

await build({
  stdin: {
    contents: `
      import MarkdownIt from 'markdown-it';
      import footnotePlugin from 'markdown-it-footnote';
      import DOMPurify from 'dompurify';
      import hljs from 'highlight.js/lib/common';
      import dockerfile from 'highlight.js/lib/languages/dockerfile';
      hljs.registerLanguage('dockerfile', dockerfile);
      export { MarkdownIt, footnotePlugin, DOMPurify, hljs };
    `,
    resolveDir: process.cwd()
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  minify: true,
  legalComments: 'eof',
  outfile: out + '/markdown-deps.js'
});

await build({
  stdin: {
    contents: `
      import katex from 'katex';
      import 'katex/contrib/mhchem';
      export default katex;
    `,
    resolveDir: process.cwd()
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  minify: true,
  legalComments: 'eof',
  outfile: out + '/katex.js'
});

await build({
  stdin: {
    contents: 'export { default } from "mermaid";',
    resolveDir: process.cwd()
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  minify: true,
  legalComments: 'eof',
  outfile: out + '/mermaid.js'
});

const rawKatexCss = readFileSync('node_modules/katex/dist/katex.min.css', 'utf8');
const woff2OnlyCss = rawKatexCss.replace(
  /,url\(fonts\/[^)]+\.(?:woff|ttf)\)\s*format\("(?:woff|truetype)"\)/g,
  ''
);
writeFileSync(out + '/katex.css', woff2OnlyCss);

for (const file of readdirSync('node_modules/katex/dist/fonts')) {
  if (file.endsWith('.woff2')) {
    cpSync('node_modules/katex/dist/fonts/' + file, out + '/fonts/' + file);
  }
}

const licenses = [
  'markdown-it/LICENSE',
  'markdown-it-footnote/LICENSE',
  'linkify-it/LICENSE',
  'mdurl/LICENSE',
  'uc.micro/LICENSE.txt',
  'entities/LICENSE',
  'punycode.js/LICENSE-MIT.txt',
  'argparse/LICENSE',
  'dompurify/LICENSE',
  'highlight.js/LICENSE',
  'katex/LICENSE',
  'commander/LICENSE',
  'mermaid/LICENSE',
  '@mermaid-js/core/LICENSE'
];
writeFileSync(out + '/markdown.LICENSE.txt', licenses.map(file => {
  const license = readFileSync('node_modules/' + file, 'utf8');
  return file + '\n' + license.trimEnd().replace(/[ \t\r]+$/gm, '');
}).join('\n\n') + '\n');
