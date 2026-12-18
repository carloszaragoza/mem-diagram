import { isMap, isScalar, parseDocument, type Document } from 'yaml';
import { splitLines } from './statements.ts';
import type { AnySourceMap, SourceElement } from './types.ts';

export type ColorScope = 'element' | 'kind';

/** A replacement in the diagram text. */
export interface Replacement {
  start: number;
  end: number;
  text: string;
}

export type ColorResult = { ok: true; edits: Replacement[] } | { ok: false; error: string };

/** What the color menu offers for an element (FR-13, FR-14, FR-15). */
export interface ColorCapabilities {
  /** This element can have its own color. */
  element: boolean;
  /** "All elements of this kind" label, for example 'all notes'. */
  kindLabel?: string;
  /** Coloring the kind switches the diagram to Mermaid's base theme (FR-18). */
  kindUsesTheme: boolean;
  /** Reset is possible for this element alone (rect colors are part of the rect line and cannot be removed). */
  elementResettable: boolean;
}

/** Theme variable used for "all of this kind" in sequence diagrams and for flowchart subgraphs. */
const THEME_VARIABLE: Record<string, { variable: string; label: string }> = {
  'sequence:participant': { variable: 'actorBkg', label: 'all participants' },
  'sequence:note': { variable: 'noteBkgColor', label: 'all notes' },
  'sequence:message': { variable: 'signalColor', label: 'all message lines' },
  'sequence:block': { variable: 'labelBoxBkgColor', label: 'all block labels' },
  'flowchart:subgraph': { variable: 'clusterBkg', label: 'all subgraphs' },
};

export function colorCapabilities(map: AnySourceMap, el: SourceElement): ColorCapabilities {
  if (map.kind === 'sequence') {
    if (el.kind === 'block' && el.keyword === 'rect') {
      return { element: true, kindLabel: 'all rect blocks', kindUsesTheme: false, elementResettable: false };
    }
    const theme = THEME_VARIABLE[`sequence:${el.kind}`];
    return { element: false, kindLabel: theme?.label, kindUsesTheme: !!theme, elementResettable: false };
  }
  if (map.kind === 'flowchart') {
    if (el.kind === 'node') return { element: true, kindLabel: 'all nodes', kindUsesTheme: false, elementResettable: true };
    if (el.kind === 'edge') return { element: true, kindLabel: 'all edges', kindUsesTheme: false, elementResettable: true };
    if (el.kind === 'subgraph') return { element: true, kindLabel: 'all subgraphs', kindUsesTheme: true, elementResettable: true };
  }
  return { element: false, kindUsesTheme: false, elementResettable: false };
}

// ------------------------------------------------------------------ helpers

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Splits "fill:#f96,stroke:rgb(1,2,3)" on commas outside parentheses. */
function splitProps(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out.map((p) => p.trim()).filter(Boolean);
}

/** Where a new statement goes: after the last non-empty line, with its indentation. */
function appendPoint(text: string): { at: number; indent: string; lead: string } {
  const lines = splitLines(text);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].text.trim() === '') continue;
    const indent = /^\s*/.exec(lines[i].text)?.[0] ?? '';
    const at = lines[i].start + lines[i].text.length;
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    return { at, indent: indent || '  ', lead: eol };
  }
  return { at: text.length, indent: '  ', lead: '\n' };
}

/**
 * Sets or removes one property in a style-like statement ("style A ...",
 * "classDef default ...", "linkStyle 3 ..."), adding or deleting the
 * statement as needed.
 */
function setStatementProp(text: string, headRe: string, headText: string, prop: string, value: string | null): Replacement[] {
  const re = new RegExp(`^([ \\t]*)(${headRe})[ \\t]+([^\\r\\n]*?)[ \\t]*;?[ \\t]*\\r?$`, 'gmd');
  let found: RegExpExecArray | null = null;
  for (let m = re.exec(text); m; m = re.exec(text)) found = m; // the last one wins in Mermaid
  if (!found) {
    if (value === null) return [];
    const p = appendPoint(text);
    return [{ start: p.at, end: p.at, text: `${p.lead}${p.indent}${headText} ${prop}:${value}` }];
  }
  const propsStart = found.indices![3][0];
  const props = splitProps(found[3]).filter((p) => p.split(':')[0].trim() !== prop);
  if (value !== null) props.push(`${prop}:${value}`);
  if (props.length === 0) {
    // Remove the whole line, including its line break.
    let start = found.index;
    let end = found.index + found[0].length;
    if (text[end] === '\r') end++;
    if (text[end] === '\n') end++;
    else if (start > 0) {
      start--;
      if (text[start - 1] === '\r') start--;
    }
    return [{ start, end, text: '' }];
  }
  return [{ start: propsStart, end: propsStart + found[3].length, text: props.join(',') }];
}

// ------------------------------------------------------------------ theme variables

const PREVIOUS = /was: (\S+)/;

/** Edits a YAML frontmatter config, keeping its comments and layout. */
function frontmatterEdit(text: string, variable: string, value: string | null): ColorResult | null {
  const lines = splitLines(text);
  if (lines.length === 0 || lines[0].text.replace(/^﻿/, '').trim() !== '---') return null;
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].text.trim() === '---') {
      close = i;
      break;
    }
  }
  if (close < 0) return null;
  const bodyStart = lines.length > 1 ? lines[1].start : text.length;
  const bodyEnd = lines[close].start;
  const doc = parseDocument(text.slice(bodyStart, bodyEnd));
  if (doc.errors.length) return { ok: false, error: 'The frontmatter is not valid YAML; fix it in the code first.' };
  applyTheme(doc, variable, value);
  const body = doc.contents && isMap(doc.contents) && doc.contents.items.length === 0 ? '' : doc.toString();
  if (body.trim() === '' || body.trim() === '{}') {
    // Nothing left: remove the frontmatter, delimiters included.
    const end = close + 1 < lines.length ? lines[close + 1].start : text.length;
    return { ok: true, edits: [{ start: 0, end, text: '' }] };
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return { ok: true, edits: [{ start: bodyStart, end: bodyEnd, text: body.replace(/\n/g, eol) }] };
}

function applyTheme(doc: Document, variable: string, value: string | null): void {
  const varsPath = ['config', 'themeVariables'];
  if (value !== null) {
    const themeNode = doc.getIn(['config', 'theme'], true);
    const current = isScalar(themeNode) ? String(themeNode.value) : undefined;
    if (current !== 'base') {
      doc.setIn(['config', 'theme'], 'base');
      const node = doc.getIn(['config', 'theme'], true);
      // Remember the theme it replaced, so Reset can restore it (FR-15).
      if (isScalar(node)) node.comment = ` was: ${current ?? '(none)'}`;
    }
    doc.setIn([...varsPath, variable], value);
    return;
  }
  if (doc.hasIn([...varsPath, variable])) doc.deleteIn([...varsPath, variable]);
  const vars = doc.getIn(varsPath, true);
  if (vars && isMap(vars) && vars.items.length > 0) return;
  if (doc.hasIn(varsPath)) doc.deleteIn(varsPath);
  const themeNode = doc.getIn(['config', 'theme'], true);
  const previous = isScalar(themeNode) ? PREVIOUS.exec(themeNode.comment ?? '')?.[1] : undefined;
  if (previous === '(none)') doc.deleteIn(['config', 'theme']);
  else if (previous) {
    doc.setIn(['config', 'theme'], previous);
    const node = doc.getIn(['config', 'theme'], true);
    if (isScalar(node)) node.comment = undefined;
  }
  const config = doc.getIn(['config'], true);
  if (config && isMap(config) && config.items.length === 0) doc.deleteIn(['config']);
}

/** Edits a %%{init: {...}}%% directive (deprecated, but read and updated in place). */
function directiveEdit(text: string, variable: string, value: string | null): ColorResult | null {
  const m = /%%\{\s*init\s*:\s*([\s\S]*?)\}%%/.exec(text);
  if (!m) return null;
  let config: { theme?: string; themeVariables?: Record<string, string> } & Record<string, unknown>;
  try {
    config = JSON.parse(m[1].replace(/'/g, '"'));
  } catch {
    return { ok: false, error: 'The %%{init}%% line could not be read; change its colors in the code.' };
  }
  if (value !== null) {
    config.theme = 'base';
    config.themeVariables = { ...(config.themeVariables ?? {}), [variable]: value };
  } else if (config.themeVariables) {
    delete config.themeVariables[variable];
    if (Object.keys(config.themeVariables).length === 0) {
      delete config.themeVariables;
      if (config.theme === 'base') delete config.theme;
    }
  }
  const json = JSON.stringify(config).replace(/"/g, "'");
  const start = m.index;
  const end = m.index + m[0].length;
  return { ok: true, edits: [{ start, end, text: json === '{}' ? '' : `%%{init: ${json}}%%` }] };
}

/** Sets or removes a theme variable, creating frontmatter when the file has none (FR-13). */
export function themeVariableEdits(text: string, variable: string, value: string | null): ColorResult {
  const fm = frontmatterEdit(text, variable, value);
  if (fm) return fm;
  const dir = directiveEdit(text, variable, value);
  if (dir) return dir;
  if (value === null) return { ok: true, edits: [] };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const yaml = ['---', 'config:', '  theme: base # was: (none)', '  themeVariables:', `    ${variable}: "${value}"`, '---', ''].join(eol);
  return { ok: true, edits: [{ start: 0, end: 0, text: yaml }] };
}

// ------------------------------------------------------------------ public entry

/**
 * The text edits that give an element (or all elements of its kind) a color,
 * or that reset it when color is null. Colors are '#rrggbb'.
 */
export function colorEdits(text: string, map: AnySourceMap, el: SourceElement, scope: ColorScope, color: string | null): ColorResult {
  if (color !== null && !/^#[0-9a-f]{6}$/i.test(color)) return { ok: false, error: `Not a color: ${color}` };
  const caps = colorCapabilities(map, el);

  if (map.kind === 'sequence' && el.kind === 'block' && el.keyword === 'rect') {
    if (color === null) return { ok: false, error: 'A rect block needs a color; pick a new one instead of resetting it.' };
    const keys = scope === 'kind' ? map.rects : [el.key];
    const edits: Replacement[] = [];
    for (const key of keys) {
      const rect = map.elements.find((e) => e.key === key);
      if (!rect) continue;
      const stmt = text.slice(rect.select.start, rect.select.end);
      const kw = /^rect\s+/i.exec(stmt);
      if (!kw) continue;
      const old = stmt.slice(kw[0].length);
      const alpha = /^rgba\([^,]+,[^,]+,[^,]+,\s*([^)]+)\)/i.exec(old)?.[1];
      const [r, g, b] = hexToRgb(color);
      const value = alpha ? `rgba(${r}, ${g}, ${b}, ${alpha.trim()})` : `rgb(${r}, ${g}, ${b})`;
      edits.push({ start: rect.select.start + kw[0].length, end: rect.select.end, text: value });
    }
    return { ok: true, edits };
  }

  if (scope === 'element' && !caps.element) return { ok: false, error: 'Mermaid cannot color this element on its own.' };
  if (scope === 'kind' && !caps.kindLabel) return { ok: false, error: 'Mermaid cannot color this kind of element.' };

  if (map.kind === 'flowchart') {
    if (el.kind === 'node' || el.kind === 'subgraph') {
      if (scope === 'element') {
        const id = el.key.slice(el.key.indexOf(':') + 1);
        return { ok: true, edits: setStatementProp(text, `style\\s+${escapeRe(id)}`, `style ${id}`, 'fill', color) };
      }
      if (el.kind === 'node') return { ok: true, edits: setStatementProp(text, 'classDef\\s+default', 'classDef default', 'fill', color) };
    }
    if (el.kind === 'edge') {
      const index = map.edges.findIndex((e) => e.key === el.key);
      const head = scope === 'element' ? `linkStyle ${index}` : 'linkStyle default';
      return { ok: true, edits: setStatementProp(text, head.replace(' ', '\\s+'), head, 'stroke', color) };
    }
  }

  const theme = THEME_VARIABLE[`${map.kind}:${el.kind}`];
  if (!theme) return { ok: false, error: 'Mermaid cannot color this kind of element.' };
  return themeVariableEdits(text, theme.variable, color);
}
