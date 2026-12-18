import type { TextSlot } from './types.ts';

const NAMED: Record<string, string> = {
  quot: '"',
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  semi: ';',
  num: '#',
  colon: ':',
};

/** Turns source text into what the user sees: entity codes decoded, <br/> as line breaks. */
export function decodeText(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/#([a-z]+);/gi, (m, name: string) => NAMED[name.toLowerCase()] ?? m);
}

export type EncodeResult = { ok: true; value: string } | { ok: false, error: string };

const entity = (c: string) => `#${c.codePointAt(0)};`;

/**
 * Turns what the user typed into source text that Mermaid reads back as the
 * same text, for the given slot. The value replaces the slot's range; for an
 * empty slot the caller adds the slot's prefix and suffix.
 */
export function encodeText(input: string, slot: TextSlot): EncodeResult {
  const text = input.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const br = (s: string) => s.split('\n').join('<br/>');
  const empty = text.trim() === '';

  switch (slot.flavor) {
    case 'seqText':
    case 'blockLabel': {
      // ';' ends a statement and '#' starts a comment in sequence diagrams.
      return { ok: true, value: br(lines.map((l) => l.replace(/[#;]/g, entity)).join('\n')).trim() };
    }
    case 'seqAlias': {
      if (empty) return { ok: false, error: 'A participant name cannot be empty.' };
      return { ok: true, value: br(text.replace(/[#;]/g, entity)).trim() };
    }
    case 'flowLabel':
    case 'subgraphTitle':
    case 'edgePipe': {
      if (empty && slot.flavor !== 'subgraphTitle') {
        return { ok: false, error: 'To remove a label, delete it in the code.' };
      }
      const pipe = slot.flavor === 'edgePipe';
      if (slot.quoted) {
        return { ok: true, value: br(text.replace(/["#]/g, entity)) };
      }
      const needsQuotes = /[[\](){}<>|";&%]|^\s|\s$/.test(text) || (pipe && /\|/.test(text));
      if (needsQuotes) {
        // The slot range is inside the brackets, so the quotes go inside them too.
        return { ok: true, value: `"${br(text.replace(/["#]/g, entity))}"` };
      }
      return { ok: true, value: br(text.replace(/#/g, entity)) };
    }
    case 'edgeInline': {
      if (empty) return { ok: false, error: 'To remove a label, delete it in the code.' };
      if (/--|==|\.-|-\.|[|>]/.test(text)) {
        return { ok: false, error: 'This label cannot contain --, ==, -., .-, | or >. Use a |label| in the code instead.' };
      }
      return { ok: true, value: br(text.replace(/[#;]/g, entity)) };
    }
  }
}

/** The full replacement for a slot: prefix and suffix are added when the slot was empty. */
export function slotReplacement(slot: TextSlot, value: string): string {
  if (slot.range.start === slot.range.end && (slot.prefix || slot.suffix)) {
    return `${slot.prefix ?? ''}${value}${slot.suffix ?? ''}`;
  }
  return value;
}
