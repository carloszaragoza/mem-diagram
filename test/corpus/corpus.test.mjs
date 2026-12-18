// Checks a folder of real diagrams: each one must render, and for sequence
// diagrams and flowcharts every drawn element must map back to its code.
//   CORPUS_DIRS=/path/to/diagrams:/other/path npm run test:corpus
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { delimiter, extname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { buildSourceMap } from '../../src/core/sourceMap.ts';
import { findMermaidBlocks } from '../../src/host/blocks.ts';
import { startHarness } from '../e2e/harness.mjs';

const dirs = (process.env.CORPUS_DIRS ?? '').split(delimiter).filter(Boolean);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (['.mermaid', '.mmd', '.md'].includes(extname(p))) out.push(p);
  }
  return out;
}

const diagrams = [];
for (const dir of dirs) {
  for (const file of walk(dir)) {
    const text = readFileSync(file, 'utf8');
    if (extname(file) === '.md') {
      findMermaidBlocks(text).forEach((b, i) => diagrams.push({ name: `${file} #${i + 1}`, text: text.slice(b.start, b.end) }));
    } else diagrams.push({ name: file, text });
  }
}

let h;
before(async () => {
  if (diagrams.length) h = await startHarness();
});
after(async () => h?.close());

test('corpus folders given', { skip: dirs.length ? false : 'set CORPUS_DIRS to run' }, () => {
  assert.ok(diagrams.length > 0, 'no diagrams found');
});

for (const d of diagrams) {
  test(d.name, async () => {
    const map = buildSourceMap(d.text);
    const res = await h.render(d.text);
    assert.equal(res.error, undefined, `Mermaid error: ${res.error?.message}`);
    if (map.kind === 'other') return;
    assert.deepEqual(map.unparsed.map((r) => d.text.slice(r.start, r.end)), [], 'statements the lexer did not read');
    assert.equal(res.mapWarning, undefined, res.mapWarning);
    const untagged = await h.page.evaluate(() =>
      [...document.querySelectorAll('[data-et="message"], [data-et="note"], [data-et="control-structure"], .messageText, g.node, [data-et="edge"]')]
        .filter((e) => !e.hasAttribute('data-dia-key'))
        .map((e) => e.outerHTML.slice(0, 120)),
    );
    assert.deepEqual(untagged, [], 'drawn elements without a code link');
    const keys = new Set(await h.page.evaluate(() => [...document.querySelectorAll('[data-dia-key]')].map((e) => e.getAttribute('data-dia-key'))));
    const missing = map.elements.filter((e) => !keys.has(e.key)).map((e) => e.key);
    assert.deepEqual(missing, [], 'code elements that are not on the diagram');
    console.log(`  ${map.kind}: ${map.elements.length} elements mapped, ${res.renderMs.toFixed(0)} ms`);
  });
}
