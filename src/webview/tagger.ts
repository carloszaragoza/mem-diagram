import { alignFlowchart, alignSequence, type DbFlowEdge, type DbSeqMessage } from '../core/align.ts';
import type { AnySourceMap, SourceElement } from '../core/types.ts';

/** Attributes the tagger writes on SVG elements. */
export const KEY_ATTR = 'data-dia-key';
export const ROLE_ATTR = 'data-dia-role'; // 'text' | 'number'
export const TEXT_ATTR = 'data-dia-text'; // index into element.texts

export interface TagResult {
  /** SVG elements for each source element key. */
  byKey: Map<string, Element[]>;
  elements: Map<string, SourceElement>;
  /** Why some elements could not be matched, if any. */
  warning?: string;
}

interface DiagramLike {
  db?: {
    getMessages?: () => DbSeqMessage[];
    getEdges?: () => DbFlowEdge[];
  };
}

function mark(res: TagResult, el: Element, key: string, role?: 'text' | 'number', textIndex?: number): void {
  if (!res.elements.has(key)) return;
  el.setAttribute(KEY_ATTR, key);
  if (role) el.setAttribute(ROLE_ATTR, role);
  if (textIndex !== undefined) el.setAttribute(TEXT_ATTR, String(textIndex));
  const list = res.byKey.get(key);
  if (list) list.push(el);
  else res.byKey.set(key, [el]);
}

/**
 * Adds data-dia-key attributes to the SVG Mermaid drew, linking each drawn
 * element to its source element. Uses the ids Mermaid writes into the SVG
 * (data-id) together with Mermaid's own parsed records.
 */
export function tagSvg(svg: SVGSVGElement, map: AnySourceMap, diagram: DiagramLike | undefined): TagResult {
  const res: TagResult = { byKey: new Map(), elements: new Map(map.elements.map((e) => [e.key, e])) };
  if (map.kind === 'sequence') tagSequence(svg, map, diagram, res);
  else if (map.kind === 'flowchart') tagFlowchart(svg, map, diagram, res);
  return res;
}

function tagSequence(svg: SVGSVGElement, map: Extract<AnySourceMap, { kind: 'sequence' }>, diagram: DiagramLike | undefined, res: TagResult): void {
  // Participants are identified by id in the SVG; they need no alignment.
  for (const el of svg.querySelectorAll('[data-et="participant"][data-id], [data-et="life-line"][data-id]')) {
    const key = `participant:${el.getAttribute('data-id')}`;
    mark(res, el, key);
    for (const t of el.querySelectorAll('text')) mark(res, t, key, 'text', 0);
  }
  for (const el of svg.querySelectorAll('.actor-bottom[name]')) {
    const key = `participant:${el.getAttribute('name')}`;
    const group = el.tagName.toLowerCase() === 'g' ? el : el.parentElement;
    if (!group) continue;
    mark(res, group, key);
    for (const t of group.querySelectorAll('text')) mark(res, t, key, 'text', 0);
  }

  const messages = diagram?.db?.getMessages?.();
  if (!messages) {
    res.warning = 'Mermaid did not return its parsed statements.';
    return;
  }
  const aligned = alignSequence(map, messages);
  if (!aligned.ok) {
    res.warning = aligned.reason;
    return;
  }
  const records = aligned.map;

  for (const line of svg.querySelectorAll('[data-et="message"][data-id]')) {
    const target = records.get(line.getAttribute('data-id') ?? '');
    if (!target) continue;
    mark(res, line, target.key);
    // Mermaid draws the message text just before the line (one <text> per line of text)...
    for (let prev = line.previousElementSibling; prev?.classList.contains('messageText'); prev = prev.previousElementSibling) {
      if (prev.hasAttribute(KEY_ATTR)) break;
      mark(res, prev, target.key, 'text', 0);
    }
    // ...and the step number just after it.
    for (let next = line.nextElementSibling; next && !next.hasAttribute('data-et'); next = next.nextElementSibling) {
      if (next.classList.contains('messageText')) break;
      mark(res, next, target.key, 'number');
      if (next.classList.contains('sequenceNumber')) break;
    }
  }
  for (const g of svg.querySelectorAll('[data-et="note"][data-id]')) {
    const target = records.get(g.getAttribute('data-id') ?? '');
    if (!target) continue;
    mark(res, g, target.key);
    for (const t of g.querySelectorAll('.noteText')) mark(res, t, target.key, 'text', 0);
  }
  for (const g of svg.querySelectorAll('[data-et="control-structure"][data-id]')) {
    // A block's group carries the id of its closing 'end' record.
    const target = records.get(g.getAttribute('data-id') ?? '');
    if (!target) continue;
    mark(res, g, target.key);
    for (const t of g.querySelectorAll('.loopText')) mark(res, t, target.key, 'text', 0);
    g.querySelectorAll('.sectionTitle').forEach((t, i) => mark(res, t, target.key, 'text', i + 1));
  }
  // rect backgrounds carry no id. Mermaid inserts each one as the SVG's first
  // child when its 'end' is reached, so the SVG lists them in reverse order of
  // their closing lines.
  const rectEls = [...svg.querySelectorAll(':scope > rect.rect')];
  const rectKeysByEnd = closingOrder(map, map.rects);
  if (rectEls.length === rectKeysByEnd.length) {
    rectEls.reverse().forEach((el, i) => mark(res, el, rectKeysByEnd[i]));
  }
}

/** Orders block keys by the position of their closing 'end' record. */
function closingOrder(map: Extract<AnySourceMap, { kind: 'sequence' }>, keys: string[]): string[] {
  const set = new Set(keys);
  return map.records.filter((r) => r.cat === 'end' && set.has(r.key)).map((r) => r.key);
}

function tagFlowchart(svg: SVGSVGElement, map: Extract<AnySourceMap, { kind: 'flowchart' }>, diagram: DiagramLike | undefined, res: TagResult): void {
  const prefix = `${svg.id}-flowchart-`;
  for (const g of svg.querySelectorAll('g.node[id]')) {
    const id = g.id.startsWith(prefix) ? g.id.slice(prefix.length).replace(/-\d+$/, '') : '';
    const key = `node:${id}`;
    mark(res, g, key);
    const label = g.querySelector('.label');
    if (label) mark(res, label, key, 'text', 0);
  }
  for (const g of svg.querySelectorAll('g.cluster[id]')) {
    const id = g.id.startsWith(`${svg.id}-`) ? g.id.slice(svg.id.length + 1) : g.id;
    const key = `subgraph:${id}`;
    mark(res, g, key);
    const label = g.querySelector('.cluster-label');
    if (label) mark(res, label, key, 'text', 0);
  }
  const edges = diagram?.db?.getEdges?.();
  if (!edges) {
    res.warning = 'Mermaid did not return its parsed edges.';
    return;
  }
  const aligned = alignFlowchart(map, edges);
  if (!aligned.ok) {
    res.warning = aligned.reason;
    return;
  }
  for (const path of svg.querySelectorAll('[data-et="edge"][data-id]')) {
    const key = aligned.map.get(path.getAttribute('data-id') ?? '');
    if (key) mark(res, path, key);
  }
  for (const label of svg.querySelectorAll('.edgeLabel .label[data-id]')) {
    const key = aligned.map.get(label.getAttribute('data-id') ?? '');
    if (key) mark(res, label.closest('g.edgeLabel') ?? label, key, 'text', 0);
  }
}
