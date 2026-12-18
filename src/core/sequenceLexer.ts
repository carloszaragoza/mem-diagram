import { readHeader, splitStatements, type Statement } from './statements.ts';
import type { Range, SeqRecord, SequenceSourceMap, SourceElement, TextSlot } from './types.ts';

const ARROW = '<<-->>|<<->>|-->>|->>|-->|->|--x|-x|--\\)|-\\)';
/** A participant id: may contain '-' as long as it does not start an arrow (my-svc is fine). */
const ACTOR = '(?:[^\\-<>:;,+]|-(?![->x)]))+?';
const MESSAGE_RE = new RegExp(`^(${ACTOR})\\s*(${ARROW})\\s*([+-]?)\\s*(${ACTOR})\\s*:(.*)$`, 'sd');
const NOTE_RE = /^note\s+(left\s+of|right\s+of|over)\s+([^:]+?)\s*:(.*)$/isd;
const PARTICIPANT_RE = /^(?:create\s+)?(participant|actor)\s+(.+)$/is;
const BLOCK_START_RE = /^(loop|alt|opt|par_over|par|critical|break|rect)(?=\s|$)\s*(.*)$/is;
const BLOCK_MID_RE = /^(else|and|option)(?=\s|$)\s*(.*)$/is;

interface OpenBlock {
  kind: 'box' | 'block';
  element?: SourceElement;
}

/**
 * Range of the text after ':' in a message or note, without a leading
 * wrap:/nowrap: marker, surrounding spaces, or a trailing # comment.
 */
function textAfterColon(stmt: Statement, colonIndexInStmt: number): Range {
  const abs = stmt.start + colonIndexInStmt + 1;
  let rest = stmt.text.slice(colonIndexInStmt + 1);
  let offset = abs;
  const wrap = /^(?:no)?wrap:/i.exec(rest);
  if (wrap) {
    rest = rest.slice(wrap[0].length);
    offset += wrap[0].length;
  }
  // A '#' that does not start an entity code starts a comment in Mermaid.
  const hash = /#(?!\w+;)/.exec(rest);
  if (hash) rest = rest.slice(0, hash.index);
  const lead = rest.length - rest.trimStart().length;
  const trimmed = rest.trim();
  return { start: offset + lead, end: offset + lead + trimmed.length };
}

/** Range of a label after a keyword (alt/else/...). Empty range at the statement end when absent. */
function labelAfterKeyword(stmt: Statement, keyword: string): TextSlot {
  const rest = stmt.text.slice(keyword.length);
  const lead = rest.length - rest.trimStart().length;
  const label = rest.trim();
  if (label === '') {
    return { range: { start: stmt.end, end: stmt.end }, flavor: 'blockLabel', prefix: ' ' };
  }
  const start = stmt.start + keyword.length + lead;
  return { range: { start, end: start + label.length }, flavor: 'blockLabel' };
}

export function lexSequence(text: string): SequenceSourceMap {
  const header = readHeader(text);
  const statements = splitStatements(text, header.bodyStart, 'sequence');
  const elements: SourceElement[] = [];
  const records: SeqRecord[] = [];
  const unparsed: Range[] = [];
  const rects: string[] = [];
  const participants = new Map<string, SourceElement>();
  const stack: OpenBlock[] = [];
  let msgCount = 0;
  let noteCount = 0;
  let blockCount = 0;

  const mention = (id: string, range: Range) => {
    if (participants.has(id)) return;
    const el: SourceElement = { key: `participant:${id}`, kind: 'participant', select: range, hits: [], texts: [] };
    participants.set(id, el);
    elements.push(el);
  };

  for (const stmt of statements) {
    const t = stmt.text;
    let m: RegExpExecArray | null;

    if (/^(autonumber)(\s|$)/i.test(t)) {
      records.push({ cat: 'autonumber', key: '' });
      continue;
    }
    // Mermaid reads these as keywords only when a space, ':' or '{' follows, so a
    // participant named Title or Details still sends messages (Details->>API: get).
    if (/^(activate|deactivate|destroy|title|accTitle|accDescr|links?|properties|details)(?=[\s:{]|$)/i.test(t)) {
      continue;
    }
    if ((m = PARTICIPANT_RE.exec(t))) {
      const kw = t.length - m[2].length;
      const rest = m[2];
      const asMatch = /\s+as\s+/i.exec(rest);
      const metaIdx = rest.indexOf('@{');
      let idEnd = rest.length;
      if (asMatch) idEnd = Math.min(idEnd, asMatch.index);
      if (metaIdx >= 0) idEnd = Math.min(idEnd, metaIdx);
      const id = rest.slice(0, idEnd).trim();
      const idStart = stmt.start + kw;
      const existing = participants.get(id);
      const el: SourceElement = existing ?? { key: `participant:${id}`, kind: 'participant', select: stmt, hits: [], texts: [] };
      el.select = { start: stmt.start, end: stmt.end };
      el.hits.push({ start: stmt.start, end: stmt.end });
      if (asMatch) {
        const aliasStart = idStart + asMatch.index + asMatch[0].length;
        const alias = rest.slice(asMatch.index + asMatch[0].length).trimEnd();
        el.texts = [{ range: { start: aliasStart, end: aliasStart + alias.length }, flavor: 'seqAlias' }];
      } else if (metaIdx < 0) {
        const at = idStart + id.length;
        el.texts = [{ range: { start: at, end: at }, flavor: 'seqAlias', prefix: ' as ' }];
      }
      if (!existing) {
        participants.set(id, el);
        elements.push(el);
      }
      continue;
    }
    if (/^box(\s|$)/i.test(t)) {
      stack.push({ kind: 'box' });
      continue;
    }
    if ((m = BLOCK_START_RE.exec(t))) {
      const keyword = m[1].toLowerCase();
      const el: SourceElement = {
        key: `block:${blockCount++}`,
        kind: 'block',
        keyword,
        select: { start: stmt.start, end: stmt.end },
        hits: [{ start: stmt.start, end: stmt.end }],
        texts: keyword === 'rect' ? [] : [labelAfterKeyword(stmt, m[1])],
      };
      elements.push(el);
      stack.push({ kind: 'block', element: el });
      records.push({ cat: 'start', key: el.key });
      if (keyword === 'rect') rects.push(el.key);
      continue;
    }
    if ((m = BLOCK_MID_RE.exec(t))) {
      const top = [...stack].reverse().find((b) => b.kind === 'block');
      if (!top?.element) {
        unparsed.push(stmt);
        continue;
      }
      top.element.hits.push({ start: stmt.start, end: stmt.end });
      top.element.texts.push(labelAfterKeyword(stmt, m[1]));
      records.push({ cat: 'mid', key: top.element.key, textIndex: top.element.texts.length - 1 });
      continue;
    }
    if (/^end$/i.test(t)) {
      const top = stack.pop();
      if (!top) {
        unparsed.push(stmt);
        continue;
      }
      if (top.kind === 'block' && top.element) {
        top.element.hits.push({ start: stmt.start, end: stmt.end });
        records.push({ cat: 'end', key: top.element.key });
      }
      continue;
    }
    if ((m = NOTE_RE.exec(t))) {
      const actorsText = m[2];
      const actorsStart = stmt.start + m.indices![2][0];
      let cursor = 0;
      for (const part of actorsText.split(',')) {
        const id = part.trim();
        const s = actorsStart + cursor + (part.length - part.trimStart().length);
        if (id) mention(id, { start: s, end: s + id.length });
        cursor += part.length + 1;
      }
      const colon = m.indices![3][0] - 1;
      const el: SourceElement = {
        key: `note:${noteCount++}`,
        kind: 'note',
        select: { start: stmt.start, end: stmt.end },
        hits: [{ start: stmt.start, end: stmt.end }],
        texts: [{ range: textAfterColon(stmt, colon), flavor: 'seqText' }],
      };
      elements.push(el);
      records.push({ cat: 'note', key: el.key });
      continue;
    }
    if ((m = MESSAGE_RE.exec(t))) {
      const from = m[1].trim();
      const to = m[4].trim();
      const fromStart = stmt.start + m.indices![1][0] + (m[1].length - m[1].trimStart().length);
      mention(from, { start: fromStart, end: fromStart + from.length });
      const toStart = stmt.start + m.indices![4][0];
      mention(to, { start: toStart, end: toStart + to.length });
      const colon = m.indices![5][0] - 1;
      const el: SourceElement = {
        key: `msg:${msgCount++}`,
        kind: 'message',
        from,
        to,
        select: { start: stmt.start, end: stmt.end },
        hits: [{ start: stmt.start, end: stmt.end }],
        texts: [{ range: textAfterColon(stmt, colon), flavor: 'seqText' }],
      };
      elements.push(el);
      records.push({ cat: 'signal', key: el.key, from, to });
      continue;
    }
    unparsed.push({ start: stmt.start, end: stmt.end });
  }

  // A participant is highlighted together with every message it sends or receives.
  for (const p of participants.values()) {
    const id = p.key.slice('participant:'.length);
    p.related = elements.filter((e) => e.kind === 'message' && (e.from === id || e.to === id)).map((e) => e.key);
    if (p.hits.length === 0) p.hits.push(p.select);
  }

  return { kind: 'sequence', elements, records, unparsed, rects };
}
