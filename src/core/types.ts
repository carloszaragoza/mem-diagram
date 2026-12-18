/** A half-open character range [start, end) in the diagram text. */
export interface Range {
  start: number;
  end: number;
}

export type ElementKind = 'participant' | 'message' | 'note' | 'block' | 'node' | 'edge' | 'subgraph';

/**
 * How a piece of text is written in the source. It decides how the text is
 * shown in the inline editor and how the new text is encoded back.
 */
export type TextFlavor =
  | 'seqText' // text after ':' in a sequence message or note
  | 'seqAlias' // participant alias after 'as'
  | 'blockLabel' // label after alt/loop/opt/else/...
  | 'flowLabel' // label inside node brackets (quoted or not)
  | 'edgePipe' // edge label between |...|
  | 'edgeInline' // edge label in -- text -->
  | 'subgraphTitle'; // subgraph title inside [...]

/** An editable piece of text belonging to an element. */
export interface TextSlot {
  /** Range of the text itself. Empty when the text does not exist yet. */
  range: Range;
  flavor: TextFlavor;
  /** Written before the text when the slot is empty (for example ' as ' or '['). */
  prefix?: string;
  /** Written after the text when the slot is empty (for example ']'). */
  suffix?: string;
  /** True when the label is written between double quotes in the source. */
  quoted?: boolean;
}

export interface SourceElement {
  /** Unique key, for example 'msg:3', 'participant:A', 'node:A', 'edge:2'. */
  key: string;
  kind: ElementKind;
  /** What is selected in the editor when the element is clicked. */
  select: Range;
  /** Ranges where a cursor highlights this element on the diagram. */
  hits: Range[];
  /** Editable texts; a block has one per label (opening label, then else/and/option labels). */
  texts: TextSlot[];
  from?: string;
  to?: string;
  /** Keys highlighted together with this element (for a participant: its messages). */
  related?: string[];
  /** Block keyword (alt, loop, rect, ...) for blocks. */
  keyword?: string;
}

export type DiagramKind = 'sequence' | 'flowchart' | 'other';

export interface SourceMap {
  kind: DiagramKind;
  elements: SourceElement[];
  /** Statements the lexer did not understand; reported for diagnostics and tests. */
  unparsed: Range[];
}

/** A statement the lexer expects Mermaid to record in its sequence message list. */
export type SeqRecordCategory = 'signal' | 'note' | 'start' | 'mid' | 'end' | 'autonumber';

export interface SeqRecord {
  cat: SeqRecordCategory;
  key: string;
  from?: string;
  to?: string;
  /** For 'mid' records: index of the label in the block's texts. */
  textIndex?: number;
}

export interface SequenceSourceMap extends SourceMap {
  kind: 'sequence';
  records: SeqRecord[];
  /** Keys of rect blocks in source order of their opening line. */
  rects: string[];
}

export interface FlowEdgeRef {
  key: string;
  from: string;
  to: string;
}

export interface FlowchartSourceMap extends SourceMap {
  kind: 'flowchart';
  /** Edges in source order, the order Mermaid stores them in. */
  edges: FlowEdgeRef[];
}

export type AnySourceMap = SequenceSourceMap | FlowchartSourceMap | (SourceMap & { kind: 'other' });
