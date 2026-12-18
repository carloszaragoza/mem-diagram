import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lexFlowchart } from '../../src/core/flowchartLexer.ts';
import { lexSequence } from '../../src/core/sequenceLexer.ts';
import { elementAt } from '../../src/core/sourceMap.ts';
import { decodeText, encodeText, slotReplacement } from '../../src/core/textCodec.ts';
import type { SourceElement } from '../../src/core/types.ts';

const slice = (text: string, r: { start: number; end: number }) => text.slice(r.start, r.end);
const byKey = (els: SourceElement[], key: string) => {
  const el = els.find((e) => e.key === key);
  assert.ok(el, `missing ${key}`);
  return el;
};

test('sequence: messages, notes, participants and text ranges', () => {
  const text = [
    '---',
    'title: demo',
    '---',
    'sequenceDiagram',
    '  autonumber',
    '  participant A as Alice',
    '  actor B',
    '  A->>B: hello #59; there',
    '  Note right of B: a note',
    '  B-->>+A:wrap: reply # comment',
    '  A->>C: go; C->>A: back',
  ].join('\n');
  const map = lexSequence(text);
  assert.deepEqual(map.unparsed, []);
  assert.deepEqual(
    map.records.map((r) => r.cat),
    ['autonumber', 'signal', 'note', 'signal', 'signal', 'signal'],
  );
  const msgs = map.elements.filter((e) => e.kind === 'message');
  assert.deepEqual(msgs.map((m) => slice(text, m.texts[0].range)), ['hello #59; there', 'reply', 'go', 'back']);
  assert.deepEqual(msgs.map((m) => `${m.from}>${m.to}`), ['A>B', 'B>A', 'A>C', 'C>A']);
  // Two statements on one line select separately.
  assert.equal(slice(text, msgs[2].select), 'A->>C: go');
  assert.equal(slice(text, msgs[3].select), 'C->>A: back');
  const alice = byKey(map.elements, 'participant:A');
  assert.equal(slice(text, alice.texts[0].range), 'Alice');
  assert.deepEqual(alice.related, ['msg:0', 'msg:1', 'msg:2', 'msg:3']);
  const b = byKey(map.elements, 'participant:B');
  assert.equal(b.texts[0].prefix, ' as ');
  assert.equal(b.texts[0].range.start, b.texts[0].range.end);
  const c = byKey(map.elements, 'participant:C');
  assert.equal(slice(text, c.select), 'C');
  assert.equal(slice(text, byKey(map.elements, 'note:0').texts[0].range), 'a note');
});

test('sequence: blocks, else labels, box and rect', () => {
  const text = [
    'sequenceDiagram',
    'box Purple Team',
    'participant A',
    'end',
    'rect rgb(1, 2, 3)',
    'alt ok',
    'A->>B: x',
    'else  failed case',
    'A->>B: y',
    'end',
    'loop',
    'B->>B: z',
    'end',
    'end',
  ].join('\n');
  const map = lexSequence(text);
  assert.deepEqual(map.unparsed, []);
  assert.deepEqual(
    map.records.map((r) => r.cat),
    ['start', 'start', 'signal', 'mid', 'signal', 'end', 'start', 'signal', 'end', 'end'],
  );
  const alt = byKey(map.elements, 'block:1');
  assert.equal(alt.keyword, 'alt');
  assert.deepEqual(alt.texts.map((s) => slice(text, s.range)), ['ok', 'failed case']);
  const loop = byKey(map.elements, 'block:2');
  assert.equal(loop.texts[0].range.start, loop.texts[0].range.end);
  assert.equal(map.rects.length, 1);
  assert.equal(slice(text, byKey(map.elements, 'block:0').select), 'rect rgb(1, 2, 3)');
});

test('flowchart: chains, & groups, labels and subgraphs', () => {
  const text = [
    'flowchart TD',
    '  A[Start] -->|yes| B(Do it)',
    '  A --> B --> C{"Decide (x)"} & D',
    '  subgraph S1 [Group one]',
    '    C -- label text --> E((End))',
    '  end',
    '  D:::warn -.-> E; E ==> F>flag]',
    '  classDef warn fill:#f96',
  ].join('\n');
  const map = lexFlowchart(text);
  assert.deepEqual(map.unparsed, []);
  assert.deepEqual(
    map.edges.map((e) => `${e.from}>${e.to}`),
    ['A>B', 'A>B', 'B>C', 'B>D', 'C>E', 'D>E', 'E>F'],
  );
  const a = byKey(map.elements, 'node:A');
  assert.equal(slice(text, a.texts[0].range), 'Start');
  assert.equal(a.hits.length, 2);
  const c = byKey(map.elements, 'node:C');
  assert.equal(slice(text, c.texts[0].range), 'Decide (x)');
  assert.equal(c.texts[0].quoted, true);
  const d = byKey(map.elements, 'node:D');
  assert.equal(d.texts[0].prefix, '[');
  const e0 = byKey(map.elements, 'edge:0');
  assert.equal(slice(text, e0.texts[0].range), 'yes');
  assert.equal(slice(text, e0.select), 'A[Start] -->|yes| B(Do it)');
  const e4 = byKey(map.elements, 'edge:4');
  assert.equal(slice(text, e4.texts[0].range), 'label text');
  assert.equal(e4.texts[0].flavor, 'edgeInline');
  const e1 = byKey(map.elements, 'edge:1');
  assert.equal(e1.texts[0].prefix, '|');
  assert.equal(slice(text, byKey(map.elements, 'subgraph:S1').texts[0].range), 'Group one');
  assert.equal(slice(text, byKey(map.elements, 'node:F').texts[0].range), 'flag');
  // The cursor on B inside "A --> B --> C" highlights node B, not an edge.
  const pos = text.indexOf('B --> C');
  assert.equal(elementAt(map.elements, pos)?.key, 'node:B');
  assert.equal(elementAt(map.elements, text.indexOf('-->|yes'))?.key, 'edge:0');
});

test('codec: round trip of special characters', () => {
  assert.equal(decodeText('a #59; b #35; c<br/>d #quot;e#quot;'), 'a ; b # c\nd "e"');
  const seq = encodeText('a ; b # c\nd', { range: { start: 0, end: 1 }, flavor: 'seqText' });
  assert.deepEqual(seq, { ok: true, value: 'a #59; b #35; c<br/>d' });
  const flowPlain = encodeText('Do (it)', { range: { start: 0, end: 1 }, flavor: 'flowLabel' });
  assert.deepEqual(flowPlain, { ok: true, value: '"Do (it)"' });
  const flowQuoted = encodeText('say "hi" #1', { range: { start: 0, end: 1 }, flavor: 'flowLabel', quoted: true });
  assert.deepEqual(flowQuoted, { ok: true, value: 'say #34;hi#34; #35;1' });
  const pipe = encodeText('a | b', { range: { start: 0, end: 1 }, flavor: 'edgePipe' });
  assert.deepEqual(pipe, { ok: true, value: '"a | b"' });
  assert.equal(encodeText('a --> b', { range: { start: 0, end: 1 }, flavor: 'edgeInline' }).ok, false);
  assert.equal(slotReplacement({ range: { start: 3, end: 3 }, flavor: 'seqAlias', prefix: ' as ' }, 'Bob'), ' as Bob');
});

test('flowchart: an edge to a subgraph id belongs to the subgraph, not a node', () => {
  const text = 'flowchart LR\n  subgraph PROC [Processors]\n    A --> B\n  end\n  X --> PROC\n';
  const map = lexFlowchart(text);
  assert.equal(map.elements.find((e) => e.key === 'node:PROC'), undefined);
  const sg = byKey(map.elements, 'subgraph:PROC');
  assert.equal(sg.hits.length, 3);
  assert.deepEqual(map.edges.map((e) => `${e.from}>${e.to}`), ['A>B', 'X>PROC']);
});

test('sequence: participant ids may contain hyphens', () => {
  const text = 'sequenceDiagram\n  participant my-svc as My service\n  my-svc->>B: x\n  B-->>-my-svc: y\n  a-b-)c-d: z\n';
  const map = lexSequence(text);
  assert.deepEqual(map.unparsed, []);
  assert.deepEqual(
    map.elements.filter((e) => e.kind === 'message').map((m) => `${m.from}>${m.to}:${slice(text, m.texts[0].range)}`),
    ['my-svc>B:x', 'B>my-svc:y', 'a-b>c-d:z'],
  );
});

test('sequence: participants named like keywords still send messages', () => {
  const text = ['sequenceDiagram', '  title Demo', '  Details->>API: get', '  Title->>Links: x', '  Properties-->>Details: y', '  activate API'].join('\n');
  const map = lexSequence(text);
  const msgs = map.elements.filter((e) => e.kind === 'message').map((e) => `${e.from}>${e.to}`);
  assert.deepEqual(msgs, ['Details>API', 'Title>Links', 'Properties>Details']);
  assert.deepEqual(map.unparsed, []);
});
