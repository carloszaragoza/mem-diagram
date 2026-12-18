import { lexFlowchart } from './flowchartLexer.ts';
import { lexSequence } from './sequenceLexer.ts';
import { readHeader } from './statements.ts';
import type { AnySourceMap, Range, SourceElement } from './types.ts';

export function buildSourceMap(text: string): AnySourceMap {
  const { kind } = readHeader(text);
  if (kind === 'sequence') return lexSequence(text);
  if (kind === 'flowchart') return lexFlowchart(text);
  return { kind: 'other', elements: [], unparsed: [] };
}

const contains = (r: Range, offset: number) => offset >= r.start && offset <= r.end;

/**
 * The element under a cursor offset: the one with the smallest hit range
 * containing it, so a node inside an edge statement wins over the edge.
 */
export function elementAt(elements: SourceElement[], offset: number): SourceElement | undefined {
  let best: SourceElement | undefined;
  let bestSize = Infinity;
  for (const el of elements) {
    for (const r of el.hits) {
      if (!contains(r, offset)) continue;
      const size = r.end - r.start;
      // Blocks only claim their own keyword lines, never what is inside them.
      if (size < bestSize) {
        best = el;
        bestSize = size;
      }
    }
  }
  return best;
}
