import type { FlowchartSourceMap, SeqRecordCategory, SequenceSourceMap } from './types.ts';

/** Mermaid's sequence LINETYPE values (mermaid 12.4.1, sequenceDb). */
const LT = {
  NOTE: 2,
  LOOP_START: 10,
  LOOP_END: 11,
  ALT_START: 12,
  ALT_ELSE: 13,
  ALT_END: 14,
  OPT_START: 15,
  OPT_END: 16,
  ACTIVE_START: 17,
  ACTIVE_END: 18,
  PAR_START: 19,
  PAR_AND: 20,
  PAR_END: 21,
  RECT_START: 22,
  RECT_END: 23,
  AUTONUMBER: 26,
  CRITICAL_START: 27,
  CRITICAL_OPTION: 28,
  CRITICAL_END: 29,
  BREAK_START: 30,
  BREAK_END: 31,
  PAR_OVER_START: 32,
} as const;

const START = new Set<number>([LT.LOOP_START, LT.ALT_START, LT.OPT_START, LT.PAR_START, LT.PAR_OVER_START, LT.RECT_START, LT.CRITICAL_START, LT.BREAK_START]);
const MID = new Set<number>([LT.ALT_ELSE, LT.PAR_AND, LT.CRITICAL_OPTION]);
const END = new Set<number>([LT.LOOP_END, LT.ALT_END, LT.OPT_END, LT.PAR_END, LT.RECT_END, LT.CRITICAL_END, LT.BREAK_END]);

/** The part of a Mermaid sequence message record the alignment reads. */
export interface DbSeqMessage {
  type?: number;
  from?: unknown;
  to?: unknown;
}

function category(type: number | undefined): SeqRecordCategory | 'skip' {
  if (type === undefined) return 'skip';
  if (type === LT.ACTIVE_START || type === LT.ACTIVE_END) return 'skip';
  if (type === LT.NOTE) return 'note';
  if (type === LT.AUTONUMBER) return 'autonumber';
  if (START.has(type)) return 'start';
  if (MID.has(type)) return 'mid';
  if (END.has(type)) return 'end';
  return 'signal';
}

function actorId(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && 'name' in v) return String((v as { name: unknown }).name);
  return undefined;
}

export interface SeqRecordTarget {
  key: string;
  /** For mid records: which label of the block. */
  textIndex?: number;
  cat: SeqRecordCategory;
}

export type AlignResult<T> = { ok: true; map: Map<string, T> } | { ok: false; reason: string };

/**
 * Pairs each record of Mermaid's message list (the 'iN' data-id in the SVG)
 * with the statement the lexer found for it. Activation records are ignored
 * on both sides. Any disagreement fails the whole alignment.
 */
export function alignSequence(map: SequenceSourceMap, db: DbSeqMessage[]): AlignResult<SeqRecordTarget> {
  const out = new Map<string, SeqRecordTarget>();
  let j = 0;
  for (let i = 0; i < db.length; i++) {
    const cat = category(db[i].type);
    if (cat === 'skip') continue;
    const rec = map.records[j];
    if (!rec) return { ok: false, reason: `Mermaid has more statements than the editor found (record ${i}).` };
    if (rec.cat !== cat) {
      return { ok: false, reason: `Statement ${j + 1}: Mermaid reads a ${cat}, the editor read a ${rec.cat}.` };
    }
    if (cat === 'signal') {
      const from = actorId(db[i].from);
      const to = actorId(db[i].to);
      if (from !== rec.from || to !== rec.to) {
        return { ok: false, reason: `Message ${rec.key}: Mermaid reads ${from} to ${to}, the editor read ${rec.from} to ${rec.to}.` };
      }
    }
    j++;
    if (rec.key) out.set(`i${i}`, { key: rec.key, textIndex: rec.textIndex, cat });
  }
  if (j !== map.records.length) {
    return { ok: false, reason: `The editor found ${map.records.length - j} statement(s) Mermaid did not record.` };
  }
  return { ok: true, map: out };
}

export interface DbFlowEdge {
  start: string;
  end: string;
  id?: string;
}

/** Pairs Mermaid's edge list (whose ids the SVG carries) with the edges the lexer found, in order. */
export function alignFlowchart(map: FlowchartSourceMap, db: DbFlowEdge[]): AlignResult<string> {
  if (db.length !== map.edges.length) {
    return { ok: false, reason: `Mermaid has ${db.length} edges, the editor found ${map.edges.length}.` };
  }
  const out = new Map<string, string>();
  for (let i = 0; i < db.length; i++) {
    const a = db[i];
    const b = map.edges[i];
    if (a.start !== b.from || a.end !== b.to) {
      return { ok: false, reason: `Edge ${i + 1}: Mermaid reads ${a.start} to ${a.end}, the editor read ${b.from} to ${b.to}.` };
    }
    if (a.id) out.set(a.id, b.key);
  }
  return { ok: true, map: out };
}
