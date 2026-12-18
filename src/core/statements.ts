import type { DiagramKind } from './types.ts';

/** One statement of the diagram: trimmed text and its offsets in the full text. */
export interface Statement {
  text: string;
  start: number;
  end: number;
}

export interface Header {
  kind: DiagramKind;
  /** Offset of the line after the diagram keyword line. */
  bodyStart: number;
  /** Offset where the keyword line starts. */
  keywordStart: number;
  /** Rest of the keyword line after the keyword (for example 'TD'). */
  keywordLineEnd: number;
}

interface Line {
  text: string;
  start: number;
}

export function splitLines(text: string, from = 0): Line[] {
  const lines: Line[] = [];
  let start = from;
  while (start <= text.length) {
    let nl = text.indexOf('\n', start);
    if (nl === -1) nl = text.length;
    let lineText = text.slice(start, nl);
    if (lineText.endsWith('\r')) lineText = lineText.slice(0, -1);
    lines.push({ text: lineText, start });
    if (nl === text.length) break;
    start = nl + 1;
  }
  return lines;
}

/**
 * Finds the diagram keyword line, skipping YAML frontmatter, %%{init}%%
 * directives, comments and blank lines.
 */
export function readHeader(text: string): Header {
  const lines = splitLines(text);
  let i = 0;
  if (lines.length > 0 && lines[0].text.replace(/^﻿/, '').trim() === '---') {
    i = 1;
    while (i < lines.length && lines[i].text.trim() !== '---') i++;
    i++;
  }
  for (; i < lines.length; i++) {
    const t = lines[i].text.trim();
    if (t === '' || t.startsWith('%%')) continue;
    const kw = /^(\S+)/.exec(t)?.[1] ?? '';
    let kind: DiagramKind = 'other';
    if (/^sequenceDiagram$/i.test(kw.replace(/;$/, ''))) kind = 'sequence';
    else if (/^(flowchart|graph)$/i.test(kw.replace(/;$/, ''))) kind = 'flowchart';
    const next = i + 1 < lines.length ? lines[i + 1].start : text.length;
    return {
      kind,
      bodyStart: next,
      keywordStart: lines[i].start + (lines[i].text.length - lines[i].text.trimStart().length),
      keywordLineEnd: lines[i].start + lines[i].text.length,
    };
  }
  return { kind: 'other', bodyStart: text.length, keywordStart: text.length, keywordLineEnd: text.length };
}

function pushTrimmed(out: Statement[], text: string, start: number, end: number): void {
  const raw = text.slice(start, end);
  const lead = raw.length - raw.trimStart().length;
  const trimmed = raw.trim();
  if (trimmed === '') return;
  out.push({ text: trimmed, start: start + lead, end: start + lead + trimmed.length });
}

/** True when the ';' at index i closes an entity code such as #59; or #quot;. */
export function isEntitySemicolon(text: string, i: number): boolean {
  let j = i - 1;
  while (j >= 0 && /\w/.test(text[j])) j--;
  return j >= 0 && j < i - 1 && text[j] === '#';
}

/**
 * Splits the body into statements. Lines that are comments are skipped.
 * Sequence diagrams split on every ';' that is not part of an entity code,
 * as Mermaid does. Flowcharts split on ';' outside quotes and brackets.
 */
export function splitStatements(text: string, bodyStart: number, mode: 'sequence' | 'flowchart'): Statement[] {
  const out: Statement[] = [];
  let skippingAccDescr = false;
  for (const line of splitLines(text, bodyStart)) {
    const t = line.text.trim();
    if (skippingAccDescr) {
      if (t.includes('}')) skippingAccDescr = false;
      continue;
    }
    if (t === '' || t.startsWith('%%')) continue;
    if (/^accDescr\s*\{/.test(t)) {
      if (!t.includes('}')) skippingAccDescr = true;
      continue;
    }
    const lineEnd = line.start + line.text.length;
    let segStart = line.start;
    let quote = false;
    let depth = 0;
    for (let i = line.start; i < lineEnd; i++) {
      const c = text[i];
      if (mode === 'flowchart') {
        if (c === '"') quote = !quote;
        else if (!quote && (c === '[' || c === '(' || c === '{')) depth++;
        else if (!quote && (c === ']' || c === ')' || c === '}')) depth = Math.max(0, depth - 1);
      }
      if (c === ';' && !quote && depth === 0 && !isEntitySemicolon(text, i)) {
        pushTrimmed(out, text, segStart, i);
        segStart = i + 1;
      }
    }
    pushTrimmed(out, text, segStart, lineEnd);
  }
  return out;
}
