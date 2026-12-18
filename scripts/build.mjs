// Builds the extension host bundle and the webview bundle, and copies the
// pinned Mermaid library next to them so the extension works offline.
import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');
mkdirSync(join(root, 'dist'), { recursive: true });
copyFileSync(join(root, 'node_modules/mermaid/dist/mermaid.min.js'), join(root, 'dist/mermaid.min.js'));

const mermaidVersion = JSON.parse(readFileSync(join(root, 'node_modules/mermaid/package.json'), 'utf8')).version;
// Minified so the published .vsix does not ship readable source; source maps stay out of the package (.vscodeignore).
const common = { bundle: true, minify: true, sourcemap: true, logLevel: 'info', absWorkingDir: root };
const configs = [
  {
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['vscode'],
    define: { __MERMAID_VERSION__: JSON.stringify(mermaidVersion) },
  },
  {
    ...common,
    entryPoints: ['src/webview/main.ts'],
    outfile: 'dist/webview.js',
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
  },
];

if (watch) {
  for (const c of configs) await (await esbuild.context(c)).watch();
} else {
  await Promise.all(configs.map((c) => esbuild.build(c)));
}
