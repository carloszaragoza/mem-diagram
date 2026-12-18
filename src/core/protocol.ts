import type { ColorScope } from './colors.ts';
import type { Range, TextSlot } from './types.ts';

export type Background = 'white' | 'transparent';

/** Messages from the extension host to the diagram webview. */
export type HostMessage =
  | {
      type: 'render';
      text: string;
      version: number;
      /** Document line of the diagram text's first line (0 for a .mermaid file). */
      lineOffset: number;
      readOnly: boolean;
      title: string;
      /** Saved in the webview state so VS Code can restore the panel after a restart. */
      restore: { uri: string; blockIndex: number };
    }
  | { type: 'cursor'; offset: number | null }
  | { type: 'export'; requestId: number; format: 'png' | 'svg'; width?: number; background: Background }
  | { type: 'notice'; message: string };

/** Messages from the diagram webview to the extension host. */
export type WebviewMessage =
  | { type: 'ready' }
  | {
      type: 'rendered';
      version: number;
      /** Set when the text does not parse; line is 0-based within the diagram text. */
      error?: { line: number | null; message: string };
      /** Set when the diagram rendered but its elements could not be matched to the code. */
      mapWarning?: string;
      renderMs: number;
    }
  | { type: 'reveal'; version: number; range: Range; flash: boolean }
  | { type: 'edit'; version: number; slot: TextSlot; value: string }
  /** Sets a color ('#rrggbb') or resets it (null) for an element or all elements of its kind. */
  | { type: 'color'; version: number; key: string; scope: ColorScope; color: string | null }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'exportRequest'; format: 'png' | 'svg' }
  | { type: 'exportResult'; requestId: number; data?: string; error?: string };
