import type { Background, HostMessage, WebviewMessage } from '../core/protocol.ts';
import { colorCapabilities, type ColorScope } from '../core/colors.ts';
import { buildSourceMap, elementAt } from '../core/sourceMap.ts';
import { splitLines } from '../core/statements.ts';
import { decodeText } from '../core/textCodec.ts';
import type { AnySourceMap, SourceElement, TextSlot } from '../core/types.ts';
import { KEY_ATTR, ROLE_ATTR, TEXT_ATTR, tagSvg, type TagResult } from './tagger.ts';

interface MermaidApi {
  initialize(config: Record<string, unknown>): void;
  parse(text: string): Promise<unknown>;
  render(id: string, text: string): Promise<{ svg: string }>;
  mermaidAPI: { getDiagramFromText(text: string): Promise<unknown> };
}
declare const mermaid: MermaidApi;
declare function acquireVsCodeApi(): { postMessage(msg: WebviewMessage): void; getState(): unknown; setState(s: unknown): void };

const vscode = acquireVsCodeApi();
const post = (msg: WebviewMessage) => vscode.postMessage(msg);

mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const viewport = $<HTMLDivElement>('viewport');
const stage = $<HTMLDivElement>('stage');
const tooltip = $<HTMLDivElement>('tooltip');
const errorBox = $<HTMLDivElement>('error');
const statusEl = $<HTMLSpanElement>('status');

interface Rendered {
  version: number;
  text: string;
  lineOffset: number;
  map: AnySourceMap;
  tags: TagResult;
  svg: SVGSVGElement;
  width: number;
  height: number;
}

let current: Extract<HostMessage, { type: 'render' }> | undefined;
let rendered: Rendered | undefined;
let stale = false;
let readOnly = false;
let renderSeq = 0;
let renderChain: Promise<void> = Promise.resolve();
let highlighted: Element[] = [];
let view = { scale: 1, x: 0, y: 0 };
let fitted = false;
let notice = '';

// ---------------------------------------------------------------- rendering

function errorInfo(err: unknown): { line: number | null; message: string } {
  const e = err as { message?: string; hash?: { loc?: { first_line?: number }; line?: number } } | undefined;
  const message = String(e?.message ?? err).trim();
  let line: number | null = null;
  const loc = e?.hash?.loc?.first_line;
  if (typeof loc === 'number') line = loc;
  else {
    const m = /line (\d+)/i.exec(message);
    if (m) line = Number(m[1]);
  }
  return { line: line === null ? null : line - 1, message };
}

/**
 * Mermaid removes YAML frontmatter before parsing, so its line numbers start
 * after it. This returns how many lines to add back.
 */
function frontmatterLines(text: string): number {
  const lines = splitLines(text);
  if (lines.length === 0 || lines[0].text.replace(/^﻿/, '').trim() !== '---') return 0;
  for (let i = 1; i < lines.length; i++) if (lines[i].text.trim() === '---') return i + 1;
  return 0;
}

/** The error with its line counted from the first line of the diagram text. */
function sourceError(err: unknown, text: string): { line: number | null; message: string } {
  const info = errorInfo(err);
  if (info.line !== null) info.line += frontmatterLines(text);
  return info;
}

function setStatus(): void {
  const parts: string[] = [];
  if (readOnly) parts.push('Read-only (Restricted Mode)');
  if (rendered?.tags.warning) parts.push(`Click-to-code is off for some elements: ${rendered.tags.warning}`);
  if (notice) parts.push(notice);
  if (editor) parts.push('Editing · Enter: save · Shift+Enter: new line · Esc: cancel');
  else if (parts.length === 0 && rendered && rendered.map.kind !== 'other') {
    parts.push(readOnly ? 'Click: go to code' : 'Click: go to code · Double-click text: edit · Right-click: color');
  }
  statusEl.textContent = parts.join(' · ');
}

function showError(info: { line: number | null; message: string }): void {
  stale = true;
  closePopup();
  document.body.classList.add('stale');
  const line = info.line === null ? null : info.line + (current?.lineOffset ?? 0) + 1;
  const first = info.message.split('\n')[0];
  errorBox.textContent = line === null ? first : `Line ${line}: ${first}`;
  errorBox.hidden = false;
  closeEditor();
  clearHighlight();
}

async function doRender(msg: Extract<HostMessage, { type: 'render' }>, seq: number): Promise<void> {
  const started = performance.now();
  const text = msg.text;
  try {
    await mermaid.parse(text);
  } catch (err) {
    if (seq !== renderSeq) return;
    const info = sourceError(err, text);
    showError(info);
    post({ type: 'rendered', version: msg.version, error: info, renderMs: performance.now() - started });
    return;
  }
  const id = `dia-svg-${seq}`;
  let svgText: string;
  try {
    svgText = (await mermaid.render(id, text)).svg;
  } catch (err) {
    document.getElementById(`d${id}`)?.remove();
    if (seq !== renderSeq) return;
    const info = sourceError(err, text);
    showError(info);
    post({ type: 'rendered', version: msg.version, error: info, renderMs: performance.now() - started });
    return;
  }
  if (seq !== renderSeq) return;
  let diagram: unknown;
  try {
    diagram = await mermaid.mermaidAPI.getDiagramFromText(text);
  } catch {
    diagram = undefined;
  }
  if (seq !== renderSeq) return;

  stage.innerHTML = svgText;
  const svg = stage.querySelector('svg') as SVGSVGElement;
  const vb = svg.viewBox.baseVal;
  const width = vb && vb.width ? vb.width : svg.getBBox().width;
  const height = vb && vb.height ? vb.height : svg.getBBox().height;
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.style.maxWidth = 'none';

  const map = buildSourceMap(text);
  const tags = tagSvg(svg, map, diagram as Parameters<typeof tagSvg>[2]);
  rendered = { version: msg.version, text, lineOffset: msg.lineOffset, map, tags, svg, width, height };
  stale = false;
  document.body.classList.remove('stale');
  errorBox.hidden = true;
  highlighted = [];
  if (!fitted) {
    fit();
    fitted = true;
  } else applyView();
  setStatus();
  post({ type: 'rendered', version: msg.version, mapWarning: tags.warning, renderMs: performance.now() - started });
  if (pendingCursor !== undefined) highlightAt(pendingCursor);
}

function render(msg: Extract<HostMessage, { type: 'render' }>): void {
  current = msg;
  readOnly = msg.readOnly;
  document.title = msg.title;
  vscode.setState(msg.restore);
  const seq = ++renderSeq;
  // Renders run one at a time; a newer request makes older ones drop out.
  renderChain = renderChain.then(() => (seq === renderSeq ? doRender(msg, seq) : undefined)).catch((err) => {
    showError(sourceError(err, msg.text));
  });
}

// ---------------------------------------------------------------- source lookups

function lineOf(offset: number): number {
  if (!rendered) return 0;
  let line = 0;
  for (let i = 0; i < offset && i < rendered.text.length; i++) if (rendered.text.charCodeAt(i) === 10) line++;
  return line + rendered.lineOffset;
}

function targetOf(node: EventTarget | null): { el: Element; key: string; element: SourceElement } | undefined {
  if (!rendered || !(node instanceof Element)) return undefined;
  const el = node.closest(`[${KEY_ATTR}]`);
  if (!el) return undefined;
  const key = el.getAttribute(KEY_ATTR)!;
  const element = rendered.tags.elements.get(key);
  return element ? { el, key, element } : undefined;
}

// ---------------------------------------------------------------- highlight (code → diagram)

let pendingCursor: number | null | undefined;

function clearHighlight(): void {
  for (const el of highlighted) el.classList.remove('dia-hl');
  highlighted = [];
}

function highlightKeys(keys: string[]): void {
  clearHighlight();
  if (!rendered) return;
  for (const key of keys) {
    for (const el of rendered.tags.byKey.get(key) ?? []) {
      el.classList.add('dia-hl');
      highlighted.push(el);
    }
  }
}

function highlightAt(offset: number | null): void {
  pendingCursor = offset;
  if (!rendered || stale || offset === null) {
    clearHighlight();
    return;
  }
  const el = elementAt(rendered.map.elements, offset);
  if (!el) {
    clearHighlight();
    return;
  }
  highlightKeys([el.key, ...(el.related ?? [])]);
}

// ---------------------------------------------------------------- zoom and pan

function applyView(): void {
  stage.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
}

function fit(): void {
  if (!rendered) return;
  const vw = viewport.clientWidth;
  const vh = viewport.clientHeight;
  const scale = Math.max(0.05, Math.min(vw / rendered.width, vh / rendered.height) * 0.95);
  view = { scale, x: (vw - rendered.width * scale) / 2, y: Math.max(8, (vh - rendered.height * scale) / 2) };
  applyView();
}

function actualSize(): void {
  if (!rendered) return;
  const vw = viewport.clientWidth;
  view = { scale: 1, x: Math.max(8, (vw - rendered.width) / 2), y: 8 };
  applyView();
}

function zoomAt(factor: number, cx: number, cy: number): void {
  const scale = Math.min(8, Math.max(0.05, view.scale * factor));
  const k = scale / view.scale;
  view = { scale, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k };
  applyView();
}

viewport.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    if (popup || editor) return;
    if (e.ctrlKey || e.metaKey) {
      // Pinch on a trackpad arrives as ctrl+wheel; Cmd/Ctrl+wheel zooms with a mouse.
      const r = viewport.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      return;
    }
    // Plain wheel and two-finger scrolling move the diagram.
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewport.clientHeight : 1;
    const dx = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
    const dy = e.shiftKey && e.deltaX === 0 ? 0 : e.deltaY;
    view.x -= dx * k;
    view.y -= dy * k;
    applyView();
  },
  { passive: false },
);

let drag: { x: number; y: number; vx: number; vy: number; moved: boolean } | undefined;
let suppressClick = false;

viewport.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || (e.target as Element).closest('#inline-editor')) return;
  drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
});
window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  if (!drag.moved) viewport.classList.add('panning');
  drag.moved = true;
  view.x = drag.vx + dx;
  view.y = drag.vy + dy;
  applyView();
});
window.addEventListener('pointerup', () => {
  if (drag?.moved) suppressClick = true;
  drag = undefined;
  viewport.classList.remove('panning');
});

// ---------------------------------------------------------------- click, hover (diagram → code)

let hoverEls: Element[] = [];

function setHover(key: string | undefined, clientX = 0, clientY = 0): void {
  for (const el of hoverEls) el.classList.remove('dia-hover');
  hoverEls = [];
  if (!key || !rendered || stale || editor) {
    tooltip.hidden = true;
    return;
  }
  const element = rendered.tags.elements.get(key);
  if (!element) return;
  hoverEls = rendered.tags.byKey.get(key) ?? [];
  for (const el of hoverEls) el.classList.add('dia-hover');
  const r = viewport.getBoundingClientRect();
  tooltip.textContent = `Line ${lineOf(element.select.start) + 1}`;
  tooltip.style.left = `${clientX - r.left + 12}px`;
  tooltip.style.top = `${clientY - r.top + 12}px`;
  tooltip.hidden = false;
}

viewport.addEventListener('mousemove', (e) => {
  if (drag?.moved) return;
  const t = targetOf(e.target);
  setHover(t?.key, e.clientX, e.clientY);
});
viewport.addEventListener('mouseleave', () => setHover(undefined));

viewport.addEventListener('click', (e) => {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  if (stale || !rendered) return;
  const t = targetOf(e.target);
  if (!t) return;
  highlightKeys([t.key, ...(t.element.related ?? [])]);
  post({ type: 'reveal', version: rendered.version, range: t.element.select, flash: true });
});

// ---------------------------------------------------------------- inline editing

let editor: HTMLTextAreaElement | undefined;
let editorBox: HTMLDivElement | undefined;
let hiddenForEdit: Element[] = [];

function closeEditor(): void {
  editorBox?.remove();
  editorBox = undefined;
  editor = undefined;
  for (const el of hiddenForEdit) (el as HTMLElement | SVGElement).style.visibility = '';
  hiddenForEdit = [];
  tooltip.hidden = true;
  setStatus();
}

/**
 * The drawn lines of the clicked text: every line of a multi-line message, for
 * example. A participant's name is drawn twice (top and bottom); only the copy
 * that was clicked counts, so the lines are grown outward from it.
 */
function textParts(key: string, index: number, clicked: Element): Element[] {
  const all = (rendered?.tags.byKey.get(key) ?? []).filter(
    (el) => el.getAttribute(ROLE_ATTR) === 'text' && Number(el.getAttribute(TEXT_ATTR) ?? 0) === index,
  );
  const seed = all.find((el) => el === clicked || el.contains(clicked) || clicked.contains(el)) ?? clicked;
  const parts = [seed];
  let box = seed.getBoundingClientRect();
  const gap = Math.max(box.height, 4) * 0.75;
  for (let grown = true; grown; ) {
    grown = false;
    for (const el of all) {
      if (parts.includes(el)) continue;
      const r = el.getBoundingClientRect();
      const overlapsX = r.left < box.right && r.right > box.left;
      const nearY = r.top <= box.bottom + gap && r.bottom >= box.top - gap;
      if (overlapsX && nearY) {
        parts.push(el);
        box = new DOMRect(
          Math.min(box.left, r.left), Math.min(box.top, r.top),
          Math.max(box.right, r.right) - Math.min(box.left, r.left),
          Math.max(box.bottom, r.bottom) - Math.min(box.top, r.top),
        );
        grown = true;
      }
    }
  }
  return parts;
}

/** The element whose computed style gives the text's font and color. */
function styleSource(el: Element): Element {
  // Mermaid colors the tspan inside a participant's text, not the text itself.
  if (el instanceof SVGTextElement) return el.querySelector('tspan') ?? el;
  return el.querySelector('.nodeLabel, .edgeLabel, p, span, text, div') ?? el;
}

/**
 * Edits the text in place, the way diagram tools do it: the box sits exactly
 * on the text, with its font, color and size at the current zoom; the drawn
 * text is hidden meanwhile (FR-10).
 */
function openEditor(target: Element, element: SourceElement, slot: TextSlot, index: number): void {
  if (!rendered) return;
  closeEditor();
  clearHighlight();
  const raw = rendered.text.slice(slot.range.start, slot.range.end);
  const original = decodeText(raw);
  const parts = textParts(element.key, index, target);
  const rects = parts.map((p) => p.getBoundingClientRect()).filter((r) => r.width > 0 || r.height > 0);
  const vr = viewport.getBoundingClientRect();
  const left = Math.min(...rects.map((r) => r.left));
  const right = Math.max(...rects.map((r) => r.right));
  const top = Math.min(...rects.map((r) => r.top));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  const cs = getComputedStyle(styleSource(parts[0]));
  const svgText = styleSource(parts[0]) instanceof SVGElement;
  const fontPx = (parseFloat(cs.fontSize) || 16) * view.scale;
  const color = svgText ? cs.fill : cs.color;

  const box = document.createElement('div');
  box.className = 'dia-edit';
  box.style.left = `${(left + right) / 2 - vr.left + viewport.scrollLeft}px`;
  box.style.top = `${(top + bottom) / 2 - vr.top + viewport.scrollTop}px`;

  const ta = document.createElement('textarea');
  ta.id = 'inline-editor';
  ta.value = original;
  ta.wrap = 'off';
  ta.spellcheck = false;
  ta.setAttribute('aria-label', `Edit ${element.kind} text`);
  ta.setAttribute('aria-describedby', 'status');
  ta.style.fontFamily = cs.fontFamily;
  ta.style.fontWeight = cs.fontWeight;
  ta.style.fontSize = `${fontPx}px`;
  ta.style.lineHeight = `${Math.max(1.15, parts.length > 1 ? (bottom - top) / parts.length / fontPx : 1.25)}`;
  const ink = color && color !== 'none' ? color : '#383839';
  ta.style.color = ink;
  ta.style.setProperty('--edit-ink', ink);
  ta.style.minWidth = `${Math.max(right - left, 2 * fontPx)}px`;


  const version = rendered.version;
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeEditor();
      viewport.focus();
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const value = ta.value;
      closeEditor();
      viewport.focus();
      if (value !== original) post({ type: 'edit', version, slot, value });
    }
  });
  // Leaving the box without Enter cancels, so nothing is written by accident.
  ta.addEventListener('blur', () => setTimeout(() => editor === ta && closeEditor(), 0));
  box.addEventListener('pointerdown', (e) => e.stopPropagation());
  box.addEventListener('dblclick', (e) => e.stopPropagation());

  box.append(ta);
  viewport.appendChild(box);
  for (const p of parts) (p as HTMLElement | SVGElement).style.visibility = 'hidden';
  hiddenForEdit = parts;
  editor = ta;
  editorBox = box;
  setHover(undefined);
  setStatus();
  ta.focus();
  ta.select();
}

viewport.addEventListener('dblclick', (e) => {
  if (stale || !rendered) return;
  if (readOnly) {
    notice = 'Editing is off in Restricted Mode.';
    setStatus();
    return;
  }
  const t = targetOf(e.target);
  if (!t) return;
  const textEl = (e.target as Element).closest(`[${ROLE_ATTR}="text"]`);
  const index = Number(textEl?.getAttribute(TEXT_ATTR) ?? 0);
  const slot = t.element.texts[index] ?? t.element.texts[0];
  if (!slot) return;
  e.preventDefault();
  openEditor(textEl ?? t.el, t.element, slot, t.element.texts[index] ? index : 0);
});

// ---------------------------------------------------------------- colors (FR-13 to FR-15)

const PALETTE = [
  '#f8d7da', '#fde2c8', '#fff3cd', '#d4edda', '#d1ecf1', '#cce5ff', '#e2d9f3', '#f5f5f5',
  '#e57373', '#ffb74d', '#fff176', '#81c784', '#4dd0e1', '#64b5f6', '#9575cd', '#90a4ae',
];

let popup: HTMLDivElement | undefined;

function closePopup(): void {
  popup?.remove();
  popup = undefined;
}

function toHex(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(color)) return `#${color.slice(1).split('').map((c) => c + c).join('')}`.toLowerCase();
  const m = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  if (!m) return '#cce5ff';
  return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
}

/** The current fill or stroke of an element as drawn, used as the picker's starting color. */
function currentColor(key: string, kind: string): string {
  const els = rendered?.tags.byKey.get(key) ?? [];
  for (const el of els) {
    const shape = el.matches('rect, polygon, circle, path, line') ? el : el.querySelector('rect, polygon, circle, path');
    if (!shape) continue;
    const cs = getComputedStyle(shape);
    const value = kind === 'edge' || kind === 'message' ? cs.stroke : cs.fill;
    if (value && value !== 'none' && !value.startsWith('url')) return toHex(value);
  }
  return '#cce5ff';
}

function placePopup(el: HTMLDivElement, x: number, y: number): void {
  const vr = viewport.getBoundingClientRect();
  viewport.appendChild(el);
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  el.style.left = `${Math.max(4, Math.min(x - vr.left, viewport.clientWidth - w - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y - vr.top, viewport.clientHeight - h - 4))}px`;
}

function sendColor(key: string, scope: ColorScope, color: string | null): void {
  if (!rendered) return;
  post({ type: 'color', version: rendered.version, key, scope, color });
}

function openColorPicker(key: string, element: SourceElement, scope: ColorScope, label: string, usesTheme: boolean, x: number, y: number): void {
  closePopup();
  const box = document.createElement('div');
  box.className = 'dia-popup dia-picker';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', `Color of ${label}`);
  let chosen = currentColor(key, element.kind);
  box.innerHTML = `<div class="dia-popup-title"></div><div class="dia-swatches"></div>
    <div class="dia-row"><input type="color" aria-label="Custom color"><input type="text" class="dia-hex" aria-label="Hex color" maxlength="7"></div>
    <div class="dia-note" hidden></div>
    <div class="dia-row dia-actions"><button class="dia-apply">Apply</button><button class="dia-cancel">Cancel</button></div>`;
  (box.querySelector('.dia-popup-title') as HTMLElement).textContent = `Color of ${label}`;
  const note = box.querySelector('.dia-note') as HTMLElement;
  if (usesTheme) {
    note.textContent = "Uses Mermaid theme variables: the diagram switches to Mermaid's base theme.";
    note.hidden = false;
  }
  const picker = box.querySelector('input[type=color]') as HTMLInputElement;
  const hex = box.querySelector('.dia-hex') as HTMLInputElement;
  const swatches = box.querySelector('.dia-swatches') as HTMLElement;
  const setChosen = (c: string) => {
    chosen = c;
    picker.value = c;
    hex.value = c;
    for (const b of swatches.querySelectorAll('button')) b.classList.toggle('selected', b.getAttribute('data-color') === c);
  };
  for (const c of PALETTE) {
    const b = document.createElement('button');
    b.className = 'dia-swatch';
    b.style.background = c;
    b.setAttribute('data-color', c);
    b.setAttribute('aria-label', c);
    b.addEventListener('click', () => setChosen(c));
    b.addEventListener('dblclick', () => apply());
    swatches.appendChild(b);
  }
  picker.addEventListener('input', () => setChosen(picker.value));
  hex.addEventListener('input', () => {
    const v = hex.value.trim();
    if (/^#[0-9a-f]{6}$/i.test(v)) setChosen(v.toLowerCase());
  });
  const apply = () => {
    closePopup();
    viewport.focus();
    sendColor(key, scope, chosen);
  };
  (box.querySelector('.dia-apply') as HTMLElement).addEventListener('click', apply);
  (box.querySelector('.dia-cancel') as HTMLElement).addEventListener('click', () => {
    closePopup();
    viewport.focus();
  });
  box.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      closePopup();
      viewport.focus();
    } else if (e.key === 'Enter' && (e.target as Element).tagName !== 'BUTTON') apply();
  });
  box.addEventListener('pointerdown', (e) => e.stopPropagation());
  box.addEventListener('wheel', (e) => e.stopPropagation());
  setChosen(chosen);
  placePopup(box, x, y);
  popup = box;
  (box.querySelector('.dia-swatch.selected') as HTMLElement | null)?.focus() ?? hex.focus();
}

function openContextMenu(x: number, y: number, key: string, element: SourceElement): void {
  if (!rendered) return;
  closePopup();
  closeEditor();
  const caps = colorCapabilities(rendered.map, element);
  const items: Array<{ label: string; run: () => void }> = [];
  const kindLabel = caps.kindLabel ?? '';
  if (caps.element) items.push({ label: 'Edit color…', run: () => openColorPicker(key, element, 'element', 'this element', false, x, y) });
  if (caps.kindLabel) {
    items.push({ label: `Edit color of ${kindLabel}…`, run: () => openColorPicker(key, element, 'kind', kindLabel, caps.kindUsesTheme, x, y) });
  }
  if (caps.elementResettable) items.push({ label: 'Reset color', run: () => sendColor(key, 'element', null) });
  if (caps.kindLabel && !(element.kind === 'block' && element.keyword === 'rect')) {
    items.push({ label: `Reset color of ${kindLabel}`, run: () => sendColor(key, 'kind', null) });
  }
  items.push({ label: 'Go to code', run: () => post({ type: 'reveal', version: rendered!.version, range: element.select, flash: true }) });

  const menu = document.createElement('div');
  menu.className = 'dia-popup dia-menu';
  menu.setAttribute('role', 'menu');
  if (!caps.element && !caps.kindLabel) {
    const info = document.createElement('div');
    info.className = 'dia-note';
    info.textContent = 'Mermaid has no color setting for this element.';
    menu.appendChild(info);
  }
  for (const item of items) {
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem');
    b.textContent = item.label;
    b.addEventListener('click', () => {
      closePopup();
      item.run();
    });
    menu.appendChild(b);
  }
  menu.addEventListener('keydown', (e) => {
    e.stopPropagation();
    const buttons = [...menu.querySelectorAll('button')];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      closePopup();
      viewport.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      buttons[(i + 1) % buttons.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
    }
  });
  menu.addEventListener('pointerdown', (e) => e.stopPropagation());
  placePopup(menu, x, y);
  popup = menu;
  (menu.querySelector('button') as HTMLButtonElement | null)?.focus();
}

viewport.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (stale || !rendered) return;
  if (readOnly) {
    notice = 'Editing is off in Restricted Mode.';
    setStatus();
    return;
  }
  const t = targetOf(e.target);
  if (!t) return;
  openContextMenu(e.clientX, e.clientY, t.key, t.element);
});

window.addEventListener('pointerdown', (e) => {
  if (popup && !popup.contains(e.target as Node)) closePopup();
});

/** Opens the color menu for the highlighted element from the keyboard (Shift+F10 or the context-menu key). */
function contextMenuFromKeyboard(): void {
  const el = highlighted[0];
  if (!el || !rendered) return;
  const key = el.getAttribute(KEY_ATTR);
  const element = key ? rendered.tags.elements.get(key) : undefined;
  if (!key || !element || readOnly || stale) return;
  const r = el.getBoundingClientRect();
  openContextMenu(r.left + r.width / 2, r.top + r.height / 2, key, element);
}

// ---------------------------------------------------------------- export

function exportSvgString(background: Background): string {
  if (!rendered) throw new Error('Nothing to export yet.');
  const clone = rendered.svg.cloneNode(true) as SVGSVGElement;
  for (const el of clone.querySelectorAll(`[${KEY_ATTR}]`)) {
    el.removeAttribute(KEY_ATTR);
    el.removeAttribute(ROLE_ATTR);
    el.removeAttribute(TEXT_ATTR);
    el.classList.remove('dia-hl', 'dia-hover');
  }
  clone.style.backgroundColor = background === 'white' ? 'white' : 'transparent';
  if (background === 'white') {
    const vb = rendered.svg.viewBox.baseVal;
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('x', String(vb.x));
    bg.setAttribute('y', String(vb.y));
    bg.setAttribute('width', String(vb.width));
    bg.setAttribute('height', String(vb.height));
    bg.setAttribute('fill', 'white');
    clone.insertBefore(bg, clone.firstChild);
  }
  return new XMLSerializer().serializeToString(clone);
}

async function exportPngBase64(width: number, background: Background): Promise<string> {
  if (!rendered) throw new Error('Nothing to export yet.');
  const svgText = exportSvgString(background);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width);
  canvas.height = Math.round((width * rendered.height) / rendered.width);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas available.');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}

async function handleExport(msg: Extract<HostMessage, { type: 'export' }>): Promise<void> {
  try {
    const data =
      msg.format === 'svg' ? exportSvgString(msg.background) : await exportPngBase64(msg.width ?? rendered?.width ?? 1024, msg.background);
    post({ type: 'exportResult', requestId: msg.requestId, data });
  } catch (err) {
    post({ type: 'exportResult', requestId: msg.requestId, error: String((err as Error)?.message ?? err) });
  }
}

// ---------------------------------------------------------------- toolbar and keys

$('btn-fit').addEventListener('click', fit);
$('btn-100').addEventListener('click', actualSize);
$('btn-in').addEventListener('click', () => zoomAt(1.25, viewport.clientWidth / 2, viewport.clientHeight / 2));
$('btn-out').addEventListener('click', () => zoomAt(0.8, viewport.clientWidth / 2, viewport.clientHeight / 2));
$('btn-svg').addEventListener('click', () => post({ type: 'exportRequest', format: 'svg' }));
$('btn-png').addEventListener('click', () => post({ type: 'exportRequest', format: 'png' }));

window.addEventListener('keydown', (e) => {
  if (editor || popup) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    post({ type: e.shiftKey ? 'redo' : 'undo' });
    return;
  }
  if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    post({ type: 'redo' });
    return;
  }
  if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
    e.preventDefault();
    contextMenuFromKeyboard();
    return;
  }
  if (mod || e.altKey || (e.target as Element)?.tagName === 'BUTTON') return;
  const cx = viewport.clientWidth / 2;
  const cy = viewport.clientHeight / 2;
  if (e.key === '+' || e.key === '=') zoomAt(1.25, cx, cy);
  else if (e.key === '-') zoomAt(0.8, cx, cy);
  else if (e.key === '0') actualSize();
  else if (e.key.toLowerCase() === 'f') fit();
});

window.addEventListener('resize', () => {
  if (fitted && rendered && view.scale < 1) fit();
});

window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'render':
      notice = '';
      render(msg);
      break;
    case 'cursor':
      highlightAt(msg.offset);
      break;
    case 'export':
      void handleExport(msg);
      break;
    case 'notice':
      notice = msg.message;
      setStatus();
      break;
  }
});

post({ type: 'ready' });
