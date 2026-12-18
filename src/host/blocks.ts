/** A ```mermaid block inside a Markdown file. Offsets are in the whole document text. */
export interface MermaidBlock {
  /** Offset of the first character of the diagram text (the line after the fence). */
  start: number;
  /** Offset just past the diagram text (the start of the closing fence line). */
  end: number;
  /** Line number of the opening fence. */
  fenceLine: number;
}

const OPEN = /^( {0,3})(`{3,}|~{3,})\s*mermaid(?:\s|$|\{)/;

export function findMermaidBlocks(text: string): MermaidBlock[] {
  const blocks: MermaidBlock[] = [];
  const lines: Array<{ start: number; text: string }> = [];
  let pos = 0;
  while (pos <= text.length) {
    let nl = text.indexOf('\n', pos);
    if (nl === -1) nl = text.length;
    lines.push({ start: pos, text: text.slice(pos, nl).replace(/\r$/, '') });
    if (nl === text.length) break;
    pos = nl + 1;
  }
  let openFence: { char: string; len: number; line: number; start: number } | undefined;
  let otherFence: { char: string; len: number } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].text;
    if (openFence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(t);
      if (close && close[1][0] === openFence.char && close[1].length >= openFence.len) {
        blocks.push({ start: openFence.start, end: lines[i].start, fenceLine: openFence.line });
        openFence = undefined;
      }
      continue;
    }
    if (otherFence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(t);
      if (close && close[1][0] === otherFence.char && close[1].length >= otherFence.len) otherFence = undefined;
      continue;
    }
    const m = OPEN.exec(t);
    if (m) {
      const next = i + 1 < lines.length ? lines[i + 1].start : text.length;
      openFence = { char: m[2][0], len: m[2].length, line: i, start: next };
      continue;
    }
    const other = /^ {0,3}(`{3,}|~{3,})/.exec(t);
    if (other) otherFence = { char: other[1][0], len: other[1].length };
  }
  if (openFence) blocks.push({ start: openFence.start, end: text.length, fenceLine: openFence.line });
  return blocks;
}
