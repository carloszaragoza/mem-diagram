import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colorCapabilities, colorEdits, type Replacement } from '../../src/core/colors.ts';
import { buildSourceMap } from '../../src/core/sourceMap.ts';

function apply(text: string, edits: Replacement[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

function recolor(text: string, key: string, scope: 'element' | 'kind', color: string | null): string {
  const map = buildSourceMap(text);
  const el = map.elements.find((e) => e.key === key);
  assert.ok(el, key);
  const res = colorEdits(text, map, el, scope, color);
  assert.ok(res.ok, res.ok ? '' : res.error);
  return apply(text, res.edits);
}

const seq = 'sequenceDiagram\n  participant A\n  rect rgb(200, 200, 200)\n    A->>B: hi\n  end\n  Note right of B: n\n';

test('rect: the rgb values of that rect line change (FR-13)', () => {
  const out = recolor(seq, 'block:0', 'element', '#cce5ff');
  assert.equal(out, seq.replace('rect rgb(200, 200, 200)', 'rect rgb(204, 229, 255)'));
  const map = buildSourceMap(seq);
  const res = colorEdits(seq, map, map.elements.find((e) => e.key === 'block:0')!, 'element', null);
  assert.equal(res.ok, false);
});

test('sequence notes: all notes via theme variables in new frontmatter, and reset removes it again (FR-13 to FR-15)', () => {
  const map = buildSourceMap(seq);
  const note = map.elements.find((e) => e.kind === 'note')!;
  assert.deepEqual(colorCapabilities(map, note), { element: false, kindLabel: 'all notes', kindUsesTheme: true, elementResettable: false });
  const colored = recolor(seq, 'note:0', 'kind', '#ffeecc');
  assert.equal(colored, '---\nconfig:\n  theme: base # was: (none)\n  themeVariables:\n    noteBkgColor: "#ffeecc"\n---\n' + seq);
  const twice = recolor(colored, 'participant:A', 'kind', '#e0f0ff');
  assert.match(twice, /actorBkg: "#e0f0ff"/);
  const resetOne = recolor(twice, 'note:0', 'kind', null);
  assert.doesNotMatch(resetOne, /noteBkgColor/);
  assert.match(resetOne, /theme: base/);
  assert.equal(recolor(resetOne, 'participant:A', 'kind', null), seq);
});

test('existing frontmatter keeps its other keys and restores the previous theme on reset', () => {
  const text = '---\ntitle: Demo # keep me\nconfig:\n  theme: forest\n---\n' + seq;
  const colored = recolor(text, 'msg:0', 'kind', '#336699');
  assert.match(colored, /title: Demo # keep me/);
  assert.match(colored, /theme: base # was: forest/);
  assert.match(colored, /signalColor: "#336699"/);
  assert.equal(recolor(colored, 'msg:0', 'kind', null), text);
});

test('a %%{init}%% directive is updated in place rather than duplicated', () => {
  const text = "%%{init: {'theme': 'default'}}%%\n" + seq;
  const colored = recolor(text, 'note:0', 'kind', '#ffeecc');
  assert.equal(colored.split('\n')[0], "%%{init: {'theme':'base','themeVariables':{'noteBkgColor':'#ffeecc'}}}%%");
  assert.doesNotMatch(colored, /^---/);
});

const flow = 'flowchart TD\n  A[Start] --> B\n  B --> C\n';

test('flowchart node: a style line is added, updated and removed (FR-13, FR-15)', () => {
  const one = recolor(flow, 'node:B', 'element', '#ff9966');
  assert.equal(one, flow.replace('B --> C\n', 'B --> C\n  style B fill:#ff9966\n'));
  const withStroke = one.replace('fill:#ff9966', 'stroke:#333,fill:#ff9966');
  const two = recolor(withStroke, 'node:B', 'element', '#00aa00');
  assert.match(two, /style B stroke:#333,fill:#00aa00/);
  assert.equal(recolor(one, 'node:B', 'element', null), flow);
  assert.match(recolor(two, 'node:B', 'element', null), /style B stroke:#333\n/);
});

test('flowchart: all nodes via classDef default, edges via linkStyle (FR-14)', () => {
  assert.match(recolor(flow, 'node:A', 'kind', '#eeeeff'), /classDef default fill:#eeeeff\n$/);
  assert.match(recolor(flow, 'edge:1', 'element', '#ff0000'), /linkStyle 1 stroke:#ff0000\n$/);
  assert.match(recolor(flow, 'edge:0', 'kind', '#ff0000'), /linkStyle default stroke:#ff0000\n$/);
});

test('CRLF files keep CRLF', () => {
  const crlf = flow.replace(/\n/g, '\r\n');
  const one = recolor(crlf, 'node:A', 'element', '#123456');
  assert.equal(one, crlf.replace('B --> C\r\n', 'B --> C\r\n  style A fill:#123456\r\n'));
  assert.doesNotMatch(one.replace(/\r\n/g, ''), /\n/);
  assert.equal(recolor(one, 'node:A', 'element', null), crlf);
});
