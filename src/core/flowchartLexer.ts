import { readHeader, splitStatements, type Statement } from './statements.ts';
import type { FlowEdgeRef, FlowchartSourceMap, Range, SourceElement, TextSlot } from './types.ts';

/** Node shapes, longest opening first. Each has the closing tokens that may end it. */
const SHAPES: Array<[string, string[]]> = [
  ['(((', [')))']],
  ['([', ['])']],
  ['[[', [']]']],
  ['[(', [')]']],
  ['((', ['))']],
  ['{{', ['}}']],
  ['[/', ['/]', '\\]']],
  ['[\\', ['\\]', '/]']],
  ['[', [']']],
  ['(', [')']],
  ['{', ['}']],
  ['>', [']']],
];

const ID_RE = /^[\wÀ-￿$]+(?:-[\wÀ-￿$]+)*/;
/** A link without inline text, optionally with an id (e1@-->) and a |label|. */
const LINK_RE = /^(?:([\w]+)@)?(<|o(?=[-=])|x(?=[-=]))?(-{2,}|={2,}|-\.+-|~{3,})(>|o(?![\w])|x(?![\w]))?/;
/** A link with inline text: -- text -->, == text ==>, -. text .-> */
const INLINE_LINK_RE = /^(<)?(--|==|-\.)(?![-=.>])\s+(.+?)\s*(-{2,}>|-{2,}[ox](?![\w])|-{3,}|={2,}>|={3,}|\.-+>|\.-+)/;

interface Vertex {
  id: string;
  start: number;
  end: number;
}

class Cursor {
  pos: number;
  readonly text: string;
  readonly base: number;
  constructor(stmt: Statement) {
    this.text = stmt.text;
    this.base = stmt.start;
    this.pos = 0;
  }
  rest(): string {
    return this.text.slice(this.pos);
  }
  skipSpaces(): void {
    while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++;
  }
  abs(i = this.pos): number {
    return this.base + i;
  }
  done(): boolean {
    return this.pos >= this.text.length;
  }
}

export function lexFlowchart(text: string): FlowchartSourceMap {
  const header = readHeader(text);
  const statements = splitStatements(text, header.bodyStart, 'flowchart');
  const elements: SourceElement[] = [];
  const unparsed: Range[] = [];
  const edges: FlowEdgeRef[] = [];
  const nodes = new Map<string, SourceElement & { labelled: boolean }>();
  const subgraphStack: SourceElement[] = [];
  let edgeCount = 0;

  const nodeFor = (id: string, occurrence: Range): SourceElement & { labelled: boolean } => {
    let el = nodes.get(id);
    if (!el) {
      el = { key: `node:${id}`, kind: 'node', select: occurrence, hits: [], texts: [], labelled: false };
      nodes.set(id, el);
      elements.push(el);
    }
    el.hits.push(occurrence);
    return el;
  };

  /** Parses a quoted or plain label starting at cur.pos and ending at one of the closers. */
  const parseLabel = (cur: Cursor, closers: string[]): { slot: TextSlot; end: number } | null => {
    const t = cur.text;
    if (t[cur.pos] === '"') {
      const close = t.indexOf('"', cur.pos + 1);
      if (close < 0) return null;
      let after = close + 1;
      while (after < t.length && /\s/.test(t[after])) after++;
      const closer = closers.find((c) => t.startsWith(c, after));
      if (!closer) return null;
      return {
        slot: { range: { start: cur.abs(cur.pos + 1), end: cur.abs(close) }, flavor: 'flowLabel', quoted: true },
        end: after + closer.length,
      };
    }
    let best = -1;
    let bestCloser = '';
    for (const c of closers) {
      const i = t.indexOf(c, cur.pos);
      if (i >= 0 && (best < 0 || i < best)) {
        best = i;
        bestCloser = c;
      }
    }
    if (best < 0) return null;
    const raw = t.slice(cur.pos, best);
    const lead = raw.length - raw.trimStart().length;
    const label = raw.trim();
    return {
      slot: { range: { start: cur.abs(cur.pos + lead), end: cur.abs(cur.pos + lead + label.length) }, flavor: 'flowLabel' },
      end: best + bestCloser.length,
    };
  };

  const parseVertex = (cur: Cursor): Vertex | null => {
    cur.skipSpaces();
    const idMatch = ID_RE.exec(cur.rest());
    if (!idMatch) return null;
    const id = idMatch[0];
    const start = cur.pos;
    cur.pos += id.length;
    let slot: TextSlot | null = null;
    const t = cur.text;
    if (t.startsWith('@{', cur.pos)) {
      const close = t.indexOf('}', cur.pos);
      if (close < 0) return null;
      const body = t.slice(cur.pos + 2, close);
      const lbl = /label\s*:\s*"([^"]*)"/d.exec(body);
      if (lbl) {
        const s = cur.abs(cur.pos + 2 + lbl.indices![1][0]);
        slot = { range: { start: s, end: s + lbl[1].length }, flavor: 'flowLabel', quoted: true };
      }
      cur.pos = close + 1;
    } else {
      for (const [open, closers] of SHAPES) {
        if (!t.startsWith(open, cur.pos)) continue;
        const save = cur.pos;
        cur.pos += open.length;
        const parsed = parseLabel(cur, closers);
        if (!parsed) {
          cur.pos = save;
          return null;
        }
        slot = parsed.slot;
        cur.pos = parsed.end;
        break;
      }
    }
    const cls = /^:::[\w-]+/.exec(cur.rest());
    if (cls) cur.pos += cls[0].length;
    const range = { start: cur.abs(start), end: cur.abs(cur.pos) };
    const node = nodeFor(id, range);
    if (slot) {
      // Mermaid keeps the last label it reads for a node.
      node.texts = [slot];
      node.select = range;
      node.labelled = true;
    } else if (!node.labelled && node.texts.length === 0) {
      const at = cur.abs(start + id.length);
      node.texts = [{ range: { start: at, end: at }, flavor: 'flowLabel', prefix: '[', suffix: ']' }];
    }
    return { id, start: cur.abs(start), end: cur.abs(cur.pos) };
  };

  const parseGroup = (cur: Cursor): Vertex[] | null => {
    const group: Vertex[] = [];
    const first = parseVertex(cur);
    if (!first) return null;
    group.push(first);
    for (;;) {
      const save = cur.pos;
      cur.skipSpaces();
      if (cur.text[cur.pos] !== '&') {
        cur.pos = save;
        break;
      }
      cur.pos++;
      const v = parseVertex(cur);
      if (!v) return null;
      group.push(v);
    }
    return group;
  };

  /** Parses a link at the cursor; returns its label slot and range, or null. */
  const parseLink = (cur: Cursor): { range: Range; slot: TextSlot } | null => {
    cur.skipSpaces();
    const rest = cur.rest();
    const inline = INLINE_LINK_RE.exec(rest);
    if (inline) {
      const textStart = rest.indexOf(inline[3], (inline[1] ?? '').length + inline[2].length);
      const slot: TextSlot = {
        range: { start: cur.abs(cur.pos + textStart), end: cur.abs(cur.pos + textStart + inline[3].length) },
        flavor: 'edgeInline',
      };
      const range = { start: cur.abs(), end: cur.abs(cur.pos + inline[0].length) };
      cur.pos += inline[0].length;
      return { range, slot };
    }
    const link = LINK_RE.exec(rest);
    if (!link) return null;
    const linkStart = cur.pos;
    cur.pos += link[0].length;
    const afterLink = cur.pos;
    const save = cur.pos;
    cur.skipSpaces();
    if (cur.text[cur.pos] === '|') {
      const close = cur.text.indexOf('|', cur.pos + 1);
      if (close < 0) return null;
      const raw = cur.text.slice(cur.pos + 1, close);
      let s = cur.pos + 1 + (raw.length - raw.trimStart().length);
      let e = s + raw.trim().length;
      let quoted = false;
      if (raw.trim().startsWith('"') && raw.trim().endsWith('"') && raw.trim().length >= 2) {
        s++;
        e--;
        quoted = true;
      }
      cur.pos = close + 1;
      return {
        range: { start: cur.abs(linkStart), end: cur.abs(cur.pos) },
        slot: { range: { start: cur.abs(s), end: cur.abs(e) }, flavor: 'edgePipe', quoted },
      };
    }
    cur.pos = save;
    const at = cur.abs(afterLink);
    return {
      range: { start: cur.abs(linkStart), end: at },
      slot: { range: { start: at, end: at }, flavor: 'edgePipe', prefix: '|', suffix: '|' },
    };
  };

  const parseChain = (stmt: Statement): boolean => {
    const cur = new Cursor(stmt);
    let left = parseGroup(cur);
    if (!left) return false;
    for (;;) {
      cur.skipSpaces();
      if (cur.done()) return true;
      const link = parseLink(cur);
      if (!link) return false;
      const right = parseGroup(cur);
      if (!right) return false;
      for (const a of left) {
        for (const b of right) {
          const key = `edge:${edgeCount++}`;
          const el: SourceElement = {
            key,
            kind: 'edge',
            from: a.id,
            to: b.id,
            select: { start: a.start, end: b.end },
            hits: [link.range],
            texts: [link.slot],
          };
          elements.push(el);
          edges.push({ key, from: a.id, to: b.id });
        }
      }
      left = right;
    }
  };

  for (const stmt of statements) {
    const t = stmt.text;
    if (/^(classDef|class|style|linkStyle|click|direction|accTitle|accDescr|title)\b/.test(t)) continue;
    let m: RegExpExecArray | null;
    if ((m = /^subgraph(?:\s+|$)(.*)$/d.exec(t))) {
      const rest = m[1];
      const restStart = stmt.start + m.indices![1][0];
      let id = '';
      const texts: TextSlot[] = [];
      const q = /^"([^"]*)"/.exec(rest);
      if (q) {
        id = q[1];
        texts.push({ range: { start: restStart + 1, end: restStart + 1 + q[1].length }, flavor: 'subgraphTitle', quoted: true });
      } else {
        const idm = /^[^\s[]+/.exec(rest);
        id = idm ? idm[0] : '';
        const br = /\[\s*("?)(.*?)\1\s*\]/d.exec(rest);
        if (br) {
          const s = restStart + br.indices![2][0];
          texts.push({ range: { start: s, end: s + br[2].length }, flavor: 'subgraphTitle', quoted: br[1] === '"' });
        }
      }
      const el: SourceElement = {
        key: `subgraph:${id}`,
        kind: 'subgraph',
        select: { start: stmt.start, end: stmt.end },
        hits: [{ start: stmt.start, end: stmt.end }],
        texts,
      };
      elements.push(el);
      subgraphStack.push(el);
      continue;
    }
    if (/^end$/.test(t)) {
      const sg = subgraphStack.pop();
      if (sg) sg.hits.push({ start: stmt.start, end: stmt.end });
      else unparsed.push(stmt);
      continue;
    }
    if (!parseChain(stmt)) unparsed.push({ start: stmt.start, end: stmt.end });
  }

  for (const n of nodes.values()) {
    n.related = elements.filter((e) => e.kind === 'edge' && (e.from === n.key.slice(5) || e.to === n.key.slice(5))).map((e) => e.key);
    delete (n as Partial<{ labelled: boolean }>).labelled;
  }

  // An edge may point at a subgraph by its id. Mermaid draws that as the
  // subgraph's box, not as a node, so those uses belong to the subgraph.
  const result = elements.filter((el) => {
    if (el.kind !== 'node') return true;
    const sg = elements.find((s) => s.kind === 'subgraph' && s.key === `subgraph:${el.key.slice(5)}`);
    if (!sg) return true;
    sg.hits.push(...el.hits);
    sg.related = [...(sg.related ?? []), ...(el.related ?? [])];
    return false;
  });

  return { kind: 'flowchart', elements: result, edges, unparsed };
}
