// End-to-end tests of the diagram webview in headless Chrome: the same HTML
// and content security policy as in VS Code, with the VS Code API replaced
// by a stub that records posted messages.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { buildSourceMap } from '../../src/core/sourceMap.ts';
import { colorEdits } from '../../src/core/colors.ts';
import { fixture, startHarness } from './harness.mjs';

function applyEdits(text, edits) {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}
function recolor(text, key, scope, color) {
  const map = buildSourceMap(text);
  const res = colorEdits(text, map, map.elements.find((e) => e.key === key), scope, color);
  assert.ok(res.ok, res.error);
  return applyEdits(text, res.edits);
}

let h;
let page;
let render;
let posted;
let consoleErrors;

before(async () => {
  h = await startHarness();
  ({ page, render, posted, consoleErrors } = h);
});

after(async () => {
  await h?.close();
});

test('sequence diagram renders and every statement maps to the code', async () => {
  const text = fixture('sequence-blocks.mmd');
  const res = await render(text);
  assert.equal(res.error, undefined);
  assert.equal(res.mapWarning, undefined, res.mapWarning);
  const map = buildSourceMap(text);
  const keys = await page.evaluate(() => [...new Set([...document.querySelectorAll('[data-dia-key]')].map((e) => e.getAttribute('data-dia-key')))]);
  for (const el of map.elements) assert.ok(keys.includes(el.key), `${el.key} is not on the diagram`);
  // Every drawn message, note and block is tagged.
  const untagged = await page.evaluate(
    () => [...document.querySelectorAll('[data-et="message"], [data-et="note"], [data-et="control-structure"], .messageText, .sequenceNumber, svg > rect.rect')].filter((e) => !e.hasAttribute('data-dia-key')).length,
  );
  assert.equal(untagged, 0);
  assert.deepEqual(consoleErrors, []);
});

test('rect backgrounds map to their own rect lines (nested and sequential)', async () => {
  const text = fixture('sequence-blocks.mmd');
  await render(text);
  const map = buildSourceMap(text);
  const pairs = await page.evaluate(() =>
    [...document.querySelectorAll('svg > rect.rect')].map((r) => [r.getAttribute('data-dia-key'), r.getAttribute('fill').replace(/\s/g, '')]),
  );
  assert.equal(pairs.length, 3);
  for (const [key, fill] of pairs) {
    const el = map.elements.find((e) => e.key === key);
    const src = text.slice(el.select.start, el.select.end).replace(/\s/g, '');
    assert.ok(src.includes(fill), `${key}: drawn ${fill}, code says ${src}`);
  }
});

test('clicking step number 57 of a 100-step diagram selects its message (FR-7) and renders fast (NFR-4)', async () => {
  const text = fixture('sequence-100.mmd');
  const res = await render(text);
  assert.equal(res.mapWarning, undefined, res.mapWarning);
  assert.ok(res.renderMs < 1000, `render took ${res.renderMs} ms`);
  const map = buildSourceMap(text);
  const messages = map.elements.filter((e) => e.kind === 'message');
  for (const n of [1, 12, 57, 104]) {
    await page.evaluate((n) => {
      window.__posted.length = 0;
      const num = [...document.querySelectorAll('text.sequenceNumber')].find((t) => t.textContent === String(n));
      num.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }, n);
    const [reveal] = await posted('reveal');
    assert.ok(reveal, `no reveal for step ${n}`);
    assert.equal(text.slice(reveal.range.start, reveal.range.end), text.slice(messages[n - 1].select.start, messages[n - 1].select.end));
  }
});

test('code cursor on a participant highlights it and its messages (FR-6)', async () => {
  const text = fixture('sequence-blocks.mmd');
  await render(text);
  const offset = text.indexOf('participant API') + 3;
  await page.evaluate((o) => window.postMessage({ type: 'cursor', offset: o }, '*'), offset);
  await page.waitForFunction(() => document.querySelectorAll('.dia-hl').length > 0);
  const keys = await page.evaluate(() => [...new Set([...document.querySelectorAll('.dia-hl')].map((e) => e.getAttribute('data-dia-key')))]);
  assert.ok(keys.includes('participant:API'));
  assert.ok(keys.filter((k) => k.startsWith('msg:')).length >= 8, keys.join(','));
});

test('flowchart nodes, edges, labels and subgraph map to the code', async () => {
  const text = fixture('flowchart.mmd');
  const res = await render(text);
  assert.equal(res.error, undefined);
  assert.equal(res.mapWarning, undefined, res.mapWarning);
  const map = buildSourceMap(text);
  const keys = await page.evaluate(() => [...new Set([...document.querySelectorAll('[data-dia-key]')].map((e) => e.getAttribute('data-dia-key')))]);
  for (const el of map.elements) assert.ok(keys.includes(el.key), `${el.key} is not on the diagram`);
  // Clicking the second A --> B edge selects that statement, not the first one.
  const second = map.elements.find((e) => e.key === 'edge:1');
  await page.evaluate(() => {
    window.__posted.length = 0;
    document.querySelector('path[data-dia-key="edge:1"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  const [reveal] = await posted('reveal');
  assert.deepEqual(reveal.range, second.select);
  assert.equal(text.slice(reveal.range.start, reveal.range.end), 'A --> B');
});

test('a syntax error keeps the last diagram, dimmed, and reports the right line (FR-5)', async () => {
  await render(fixture('flowchart.mmd'));
  const text = fixture('broken.mmd');
  const res = await render(text);
  assert.ok(res.error, 'expected an error');
  assert.equal(text.split('\n')[res.error.line].trim(), 'A->>>: broken');
  const state = await page.evaluate(() => ({ stale: document.body.classList.contains('stale'), hasSvg: !!document.querySelector('#stage svg') }));
  assert.deepEqual(state, { stale: true, hasSvg: true });
  // Clicks do nothing while the diagram is stale.
  await page.evaluate(() => {
    window.__posted.length = 0;
    document.querySelector('[data-dia-key]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  assert.deepEqual(await posted('reveal'), []);
});

test('double-click opens the inline editor with decoded text; Enter sends the edit (FR-10)', async () => {
  const text = fixture('sequence-blocks.mmd');
  await render(text);
  const box = await page.evaluate(() => {
    const t = [...document.querySelectorAll('text.messageText')].find((e) => e.textContent.includes('GET /items'));
    t.scrollIntoView();
    const r = t.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.click(box.x, box.y, { count: 2 });
  await page.waitForSelector('#inline-editor');
  assert.equal(await page.$eval('#inline-editor', (t) => t.value), 'GET /items ; page 1');
  await page.evaluate(() => (window.__posted.length = 0));
  await page.keyboard.down('Meta');
  await page.keyboard.press('a');
  await page.keyboard.up('Meta');
  await page.keyboard.type('GET /items # all');
  await page.keyboard.press('Enter');
  const [edit] = await posted('edit');
  assert.equal(edit.value, 'GET /items # all');
  assert.equal(text.slice(edit.slot.range.start, edit.slot.range.end), 'GET /items #59; page 1');
  assert.equal(await page.$('#inline-editor'), null);
});

test('the inline editor sits on the clicked copy of a name, in its font, and hides the drawn text (FR-10)', async () => {
  await render(fixture('sequence-blocks.mmd'));
  const target = await page.evaluate(() => {
    const t = [...document.querySelectorAll('[data-dia-role="text"][data-dia-key^="participant:"]')].pop();
    t.scrollIntoView();
    const r = t.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, h: r.height, size: parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM().a };
  });
  await page.mouse.click(target.x, target.y, { count: 2 });
  await page.waitForSelector('#inline-editor');
  const ed = await page.$eval('#inline-editor', (t) => {
    const r = t.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, h: r.height, size: parseFloat(t.style.fontSize), bg: getComputedStyle(t).backgroundColor };
  });
  assert.ok(Math.abs(ed.x - target.x) < 4 && Math.abs(ed.y - target.y) < 4, `editor centered on the text: ${JSON.stringify({ ed, target })}`);
  assert.ok(ed.h < target.h * 2.5, 'editor is one line tall, not stretched over both copies of the name');
  assert.ok(Math.abs(ed.size - target.size) < 0.5, 'editor uses the drawn font size');
  assert.equal(ed.bg, 'rgb(255, 255, 255)');
  assert.equal(await page.$$eval('[data-dia-role="text"]', (els) => els.filter((e) => e.style.visibility === 'hidden').length), 1);
  await page.keyboard.press('Escape');
  assert.equal(await page.$$eval('[data-dia-role="text"]', (els) => els.filter((e) => e.style.visibility === 'hidden').length), 0);
});

test('Escape cancels the inline editor without an edit', async () => {
  await render(fixture('flowchart.mmd'));
  const box = await page.evaluate(() => {
    const r = document.querySelector('[data-dia-key="node:A"] .label').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.click(box.x, box.y, { count: 2 });
  await page.waitForSelector('#inline-editor');
  assert.equal(await page.$eval('#inline-editor', (t) => t.value), 'Start');
  await page.evaluate(() => (window.__posted.length = 0));
  await page.keyboard.type('changed');
  await page.keyboard.press('Escape');
  assert.deepEqual(await posted('edit'), []);
});

test('read-only mode refuses inline editing', async () => {
  await render(fixture('flowchart.mmd'), { readOnly: true });
  await page.evaluate(() => document.querySelector('[data-dia-key="node:A"] .label').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  assert.equal(await page.$('#inline-editor'), null);
});

test('Cmd+Z on the diagram asks the host to undo (FR-12)', async () => {
  await render(fixture('flowchart.mmd'));
  await page.focus('#viewport');
  await page.evaluate(() => (window.__posted.length = 0));
  await page.keyboard.down('Meta');
  await page.keyboard.press('z');
  await page.keyboard.up('Meta');
  assert.equal((await posted('undo')).length, 1);
});

for (const name of ['flowchart.mmd', 'sequence-blocks.mmd']) {
  test(`export ${name} as PNG and SVG (FR-17)`, async () => {
    await render(fixture(name));
    for (const background of ['white', 'transparent']) {
      await page.evaluate((bg) => {
        window.__posted.length = 0;
        window.postMessage({ type: 'export', requestId: 7, format: 'png', width: 800, background: bg }, '*');
      }, background);
      await page.waitForFunction(() => window.__posted.some((m) => m.type === 'exportResult'));
      const [png] = await posted('exportResult');
      assert.equal(png.error, undefined, png.error);
      const bytes = Buffer.from(png.data, 'base64');
      assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
      assert.equal(bytes.readUInt32BE(16), 800);
    }
    await page.evaluate(() => {
      window.__posted.length = 0;
      window.postMessage({ type: 'export', requestId: 8, format: 'svg', background: 'white' }, '*');
    });
    await page.waitForFunction(() => window.__posted.some((m) => m.type === 'exportResult'));
    const [svg] = await posted('exportResult');
    assert.match(svg.data, /^<svg/);
    assert.doesNotMatch(svg.data, /data-dia-/);
  });
}


test('right-click a note offers "all notes"; picking a swatch sends the color (FR-13, FR-14)', async () => {
  await render(fixture('sequence-blocks.mmd'));
  const box = await page.evaluate(() => {
    const r = document.querySelector('[data-dia-key="note:0"] rect').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.click(box.x, box.y, { button: 'right' });
  await page.waitForSelector('.dia-menu');
  const labels = await page.$$eval('.dia-menu button', (bs) => bs.map((b) => b.textContent));
  assert.deepEqual(labels, ['Edit color of all notes…', 'Reset color of all notes', 'Go to code']);
  await page.evaluate(() => (window.__posted.length = 0));
  await page.click('.dia-menu button');
  await page.waitForSelector('.dia-picker');
  assert.match(await page.$eval('.dia-picker .dia-note', (n) => n.textContent), /base theme/);
  await page.click('.dia-swatch[data-color="#d4edda"]');
  await page.click('.dia-apply');
  const [color] = await posted('color');
  assert.deepEqual({ key: color.key, scope: color.scope, color: color.color }, { key: 'note:0', scope: 'kind', color: '#d4edda' });
  assert.equal(await page.$('.dia-popup'), null);
});

test('right-click a flowchart node offers this node or all nodes, and reset', async () => {
  await render(fixture('flowchart.mmd'));
  const box = await page.evaluate(() => {
    const r = document.querySelector('[data-dia-key="node:B"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.click(box.x, box.y, { button: 'right' });
  await page.waitForSelector('.dia-menu');
  const labels = await page.$$eval('.dia-menu button', (bs) => bs.map((b) => b.textContent));
  assert.deepEqual(labels, ['Edit color…', 'Edit color of all nodes…', 'Reset color', 'Reset color of all nodes', 'Go to code']);
  await page.evaluate(() => (window.__posted.length = 0));
  await page.click('.dia-menu button:nth-child(3)');
  const [color] = await posted('color');
  assert.deepEqual({ key: color.key, scope: color.scope, color: color.color }, { key: 'node:B', scope: 'element', color: null });
  await page.keyboard.press('Escape');
});

test('the syntax written for colors renders in those colors', async () => {
  let text = fixture('sequence-blocks.mmd');
  text = recolor(text, 'note:0', 'kind', '#d4edda');
  text = recolor(text, 'block:0', 'element', '#cce5ff');
  const res = await render(text);
  assert.equal(res.error, undefined, res.error?.message);
  const fills = await page.evaluate(() => ({
    note: getComputedStyle(document.querySelector('[data-dia-key="note:0"] rect')).fill,
    rect: document.querySelector('[data-dia-key="block:0"]').getAttribute('fill'),
  }));
  assert.equal(fills.note, 'rgb(212, 237, 218)');
  assert.equal(fills.rect.replace(/\s/g, ''), 'rgb(204,229,255)');
  let flow = recolor(fixture('flowchart.mmd'), 'node:B', 'element', '#ff9966');
  flow = recolor(flow, 'edge:2', 'element', '#ff0000');
  const res2 = await render(flow);
  assert.equal(res2.error, undefined, res2.error?.message);
  const flowColors = await page.evaluate(() => ({
    node: getComputedStyle(document.querySelector('[data-dia-key="node:B"] rect, [data-dia-key="node:B"] path')).fill,
    edge: getComputedStyle(document.querySelector('path[data-dia-key="edge:2"]')).stroke,
  }));
  assert.equal(flowColors.node, 'rgb(255, 153, 102)');
  assert.equal(flowColors.edge, 'rgb(255, 0, 0)');
});

test('no console or CSP errors during the run', () => {
  assert.deepEqual(consoleErrors, []);
});

test('a diagram cannot run script: click callbacks, javascript: links and HTML labels do nothing (NFR-9)', async () => {
  const text = [
    'flowchart TD',
    '  A["<img src=x onerror=window.__pwned=1>"] --> B[link]',
    '  B --> C["<script>window.__pwned=2</script>"]',
    '  click A callback "tip"',
    '  click B "javascript:window.__pwned=3"',
  ].join('\n');
  const url = page.url();
  await page.evaluate(() => {
    window.callback = () => (window.__pwned = 4);
  });
  const res = await render(text);
  assert.equal(res.error, undefined);
  for (const key of ['node:A', 'node:B', 'node:C']) {
    await page.evaluate((k) => {
      const el = document.querySelector(`[data-dia-key="${k}"]`);
      el?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      el?.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }, key);
  }
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#stage script, #stage [onerror], #stage a[href^="javascript"]').length), 0);
});
