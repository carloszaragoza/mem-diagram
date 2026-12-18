import * as vscode from 'vscode';
import type { Background, HostMessage, WebviewMessage } from '../core/protocol.ts';
import { colorEdits } from '../core/colors.ts';
import { buildSourceMap } from '../core/sourceMap.ts';
import { encodeText, slotReplacement } from '../core/textCodec.ts';
import { findMermaidBlocks } from './blocks.ts';
import { makeNonce, webviewHtml } from './html.ts';

export const VIEW_TYPE = 'mermaidDiagram';
const DEBOUNCE_MS = 300;

/** The diagram text inside a document: the whole file, or one ```mermaid block of a Markdown file. */
interface DiagramSource {
  text: string;
  start: number;
  lineOffset: number;
}

const flashDecoration = vscode.window.createTextEditorDecorationType({
  backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
  isWholeLine: true,
});

/** One diagram view, linked to one document (or one block of a Markdown document). */
export class DiagramPanel {
  static readonly panels = new Set<DiagramPanel>();
  static active: DiagramPanel | undefined;
  static diagnostics: vscode.DiagnosticCollection;
  static onActiveChange: () => void = () => {};

  private timer: ReturnType<typeof setTimeout> | undefined;
  private ready = false;
  private lastSource: DiagramSource | undefined;
  private lastVersion = -1;
  private error: vscode.Diagnostic | undefined;
  private exportRequests = new Map<number, (r: { data?: string; error?: string }) => void>();
  private nextRequestId = 1;
  private readonly disposables: vscode.Disposable[] = [];

  static find(uri: vscode.Uri, blockIndex: number): DiagramPanel | undefined {
    for (const p of DiagramPanel.panels) if (p.uri.toString() === uri.toString() && p.blockIndex === blockIndex) return p;
    return undefined;
  }

  static forDocument(uri: vscode.Uri): DiagramPanel[] {
    return [...DiagramPanel.panels].filter((p) => p.uri.toString() === uri.toString());
  }

  static create(extensionUri: vscode.Uri, uri: vscode.Uri, blockIndex: number, sourceColumn: vscode.ViewColumn | undefined): DiagramPanel {
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      'Diagram',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      DiagramPanel.webviewOptions(extensionUri),
    );
    return new DiagramPanel(extensionUri, panel, uri, blockIndex, sourceColumn);
  }

  static webviewOptions(extensionUri: vscode.Uri): vscode.WebviewPanelOptions & vscode.WebviewOptions {
    return {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist'), vscode.Uri.joinPath(extensionUri, 'media')],
    };
  }

  readonly panel: vscode.WebviewPanel;
  uri: vscode.Uri;
  readonly blockIndex: number;
  private sourceColumn: vscode.ViewColumn | undefined;

  constructor(
    extensionUri: vscode.Uri,
    panel: vscode.WebviewPanel,
    uri: vscode.Uri,
    blockIndex: number,
    sourceColumn: vscode.ViewColumn | undefined,
  ) {
    this.panel = panel;
    this.uri = uri;
    this.blockIndex = blockIndex;
    this.sourceColumn = sourceColumn;
    DiagramPanel.panels.add(this);
    const webview = panel.webview;
    const asUri = (...p: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...p)).toString();
    panel.iconPath = {
      light: vscode.Uri.joinPath(extensionUri, 'media', 'icon-light.svg'),
      dark: vscode.Uri.joinPath(extensionUri, 'media', 'icon-dark.svg'),
    };
    webview.html = webviewHtml(
      { cspSource: webview.cspSource, mermaidJs: asUri('dist', 'mermaid.min.js'), webviewJs: asUri('dist', 'webview.js'), css: asUri('media', 'webview.css') },
      makeNonce(),
    );
    this.disposables.push(
      webview.onDidReceiveMessage((m: WebviewMessage) => void this.onMessage(m)),
      panel.onDidDispose(() => this.dispose()),
      panel.onDidChangeViewState((e) => {
        if (e.webviewPanel.active) DiagramPanel.active = this;
        else if (DiagramPanel.active === this) DiagramPanel.active = undefined;
        DiagramPanel.onActiveChange();
      }),
    );
    DiagramPanel.active = this;
    DiagramPanel.onActiveChange();
    this.updateTitle();
  }

  private post(msg: HostMessage): void {
    void this.panel.webview.postMessage(msg);
  }

  private document(): vscode.TextDocument | undefined {
    return vscode.workspace.textDocuments.find((d) => d.uri.toString() === this.uri.toString());
  }

  private source(doc: vscode.TextDocument): DiagramSource | undefined {
    const text = doc.getText();
    if (this.blockIndex < 0) return { text, start: 0, lineOffset: 0 };
    const block = findMermaidBlocks(text)[this.blockIndex];
    if (!block) return undefined;
    return { text: text.slice(block.start, block.end), start: block.start, lineOffset: doc.positionAt(block.start).line };
  }

  updateTitle(): void {
    const name = this.uri.path.split('/').pop() ?? 'diagram';
    this.panel.title = this.blockIndex < 0 ? `Diagram: ${name}` : `Diagram: ${name} #${this.blockIndex + 1}`;
  }

  /** Redraws after the code stops changing for a moment (FR-4). */
  scheduleUpdate(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.update(), DEBOUNCE_MS);
  }

  async update(): Promise<void> {
    this.timer = undefined;
    if (!this.ready) return;
    const doc = this.document() ?? (await vscode.workspace.openTextDocument(this.uri).then(undefined, () => undefined));
    if (!doc) return;
    const src = this.source(doc);
    if (!src) {
      this.post({ type: 'notice', message: `Mermaid block ${this.blockIndex + 1} no longer exists in this file.` });
      return;
    }
    this.lastSource = src;
    this.post({
      type: 'render',
      text: src.text,
      version: doc.version,
      lineOffset: src.lineOffset,
      readOnly: !vscode.workspace.isTrusted,
      title: this.panel.title,
      restore: { uri: this.uri.toString(), blockIndex: this.blockIndex },
    });
  }

  /** Tells the diagram where the cursor is, so it can highlight that element (FR-6). */
  cursorMoved(editor: vscode.TextEditor): void {
    const doc = editor.document;
    if (doc.version !== this.lastVersion || !this.lastSource) return;
    const offset = doc.offsetAt(editor.selection.active) - this.lastSource.start;
    const inside = offset >= 0 && offset <= this.lastSource.text.length;
    this.post({ type: 'cursor', offset: inside ? offset : null });
  }

  private editorForDocument(): vscode.TextEditor | undefined {
    const editors = vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === this.uri.toString());
    return editors.find((e) => e.viewColumn === this.sourceColumn) ?? editors[0];
  }

  private async onMessage(msg: WebviewMessage): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        await this.update();
        break;
      case 'rendered':
        this.lastVersion = msg.version;
        this.setError(msg.error);
        break;
      case 'reveal':
        await this.revealCode(msg.version, msg.range.start, msg.range.end);
        break;
      case 'edit':
        await this.applyEdit(msg);
        break;
      case 'color':
        await this.applyColor(msg);
        break;
      case 'undo':
      case 'redo':
        await this.undoRedo(msg.type);
        break;
      case 'exportRequest':
        await this.exportDiagram(msg.format);
        break;
      case 'exportResult': {
        const resolve = this.exportRequests.get(msg.requestId);
        this.exportRequests.delete(msg.requestId);
        resolve?.(msg);
        break;
      }
    }
  }

  private setError(error: { line: number | null; message: string } | undefined): void {
    this.error = undefined;
    if (error && this.lastSource) {
      const line = this.lastSource.lineOffset + (error.line ?? 0);
      const range = new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER);
      const first = error.message.split('\n')[0];
      const detail = error.message.split('\n').slice(1).join('\n').trim();
      this.error = new vscode.Diagnostic(range, detail ? `${first}\n${detail}` : first, vscode.DiagnosticSeverity.Error);
      this.error.source = 'Mermaid';
    }
    const all = DiagramPanel.forDocument(this.uri).flatMap((p) => (p.error ? [p.error] : []));
    DiagramPanel.diagnostics.set(this.uri, all);
  }

  /** Selects the code of a clicked element and briefly highlights its lines (FR-7, FR-8). */
  private async revealCode(version: number, start: number, end: number): Promise<void> {
    const doc = this.document();
    if (!doc || !this.lastSource || doc.version !== version) return;
    const range = new vscode.Range(doc.positionAt(this.lastSource.start + start), doc.positionAt(this.lastSource.start + end));
    const visible = this.editorForDocument();
    const editor = await vscode.window.showTextDocument(doc, {
      viewColumn: visible?.viewColumn ?? this.sourceColumn ?? vscode.ViewColumn.One,
      preserveFocus: true,
      selection: range,
    });
    this.sourceColumn = editor.viewColumn;
    editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    editor.setDecorations(flashDecoration, [range]);
    setTimeout(() => editor.setDecorations(flashDecoration, []), 1500);
  }

  /** Writes text edited on the diagram into the code as one undoable edit (FR-10, FR-11, FR-12). */
  private async applyEdit(msg: Extract<WebviewMessage, { type: 'edit' }>): Promise<void> {
    if (!vscode.workspace.isTrusted) return;
    const doc = this.document();
    if (!doc || !this.lastSource) return;
    if (doc.version !== msg.version) {
      this.post({ type: 'notice', message: 'The code changed while you were editing; the edit was not applied.' });
      return;
    }
    const encoded = encodeText(msg.value, msg.slot);
    if (!encoded.ok) {
      this.post({ type: 'notice', message: encoded.error });
      void vscode.window.showWarningMessage(encoded.error);
      return;
    }
    const slot = msg.slot;
    if (slot.range.start === slot.range.end && encoded.value === '') return;
    const base = this.lastSource.start;
    const range = new vscode.Range(doc.positionAt(base + slot.range.start), doc.positionAt(base + slot.range.end));
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, range, slotReplacement(slot, encoded.value));
    const ok = await vscode.workspace.applyEdit(edit);
    if (!ok) this.post({ type: 'notice', message: 'VS Code refused the edit.' });
  }

  /** Writes a color change as Mermaid syntax, as one undoable edit (FR-13 to FR-15). */
  private async applyColor(msg: Extract<WebviewMessage, { type: 'color' }>): Promise<void> {
    if (!vscode.workspace.isTrusted) return;
    const doc = this.document();
    if (!doc || !this.lastSource) return;
    if (doc.version !== msg.version) {
      this.post({ type: 'notice', message: 'The code changed; the color was not applied.' });
      return;
    }
    const text = this.lastSource.text;
    const map = buildSourceMap(text);
    const element = map.elements.find((e) => e.key === msg.key);
    if (!element) return;
    const result = colorEdits(text, map, element, msg.scope, msg.color);
    if (!result.ok) {
      this.post({ type: 'notice', message: result.error });
      void vscode.window.showWarningMessage(result.error);
      return;
    }
    if (result.edits.length === 0) {
      this.post({ type: 'notice', message: 'There was no color to reset.' });
      return;
    }
    const base = this.lastSource.start;
    const edit = new vscode.WorkspaceEdit();
    for (const r of result.edits) {
      edit.replace(doc.uri, new vscode.Range(doc.positionAt(base + r.start), doc.positionAt(base + r.end)), r.text);
    }
    const ok = await vscode.workspace.applyEdit(edit);
    if (!ok) this.post({ type: 'notice', message: 'VS Code refused the edit.' });
  }

  private async undoRedo(command: 'undo' | 'redo'): Promise<void> {
    const doc = this.document();
    if (!doc) return;
    const visible = this.editorForDocument();
    await vscode.window.showTextDocument(doc, { viewColumn: visible?.viewColumn ?? this.sourceColumn, preserveFocus: false });
    await vscode.commands.executeCommand(command);
    this.panel.reveal(this.panel.viewColumn, false);
  }

  private requestExport(msg: Omit<Extract<HostMessage, { type: 'export' }>, 'requestId'>): Promise<{ data?: string; error?: string }> {
    const requestId = this.nextRequestId++;
    return new Promise((resolve) => {
      this.exportRequests.set(requestId, resolve);
      this.post({ ...msg, requestId } as HostMessage);
      setTimeout(() => {
        if (this.exportRequests.delete(requestId)) resolve({ error: 'The diagram did not answer in time.' });
      }, 30000);
    });
  }

  /** Exports the current diagram as PNG or SVG through a save dialog (FR-17). */
  async exportDiagram(format: 'png' | 'svg'): Promise<void> {
    let width: number | undefined;
    if (format === 'png') {
      const input = await vscode.window.showInputBox({
        title: 'Export PNG',
        prompt: 'Width of the image in pixels',
        value: '2000',
        validateInput: (v) => (/^\d+$/.test(v) && +v >= 100 && +v <= 16000 ? undefined : 'Enter a whole number from 100 to 16000.'),
      });
      if (!input) return;
      width = Number(input);
    }
    const bg = await vscode.window.showQuickPick(
      [
        { label: 'White background', value: 'white' as Background },
        { label: 'Transparent background', value: 'transparent' as Background },
      ],
      { title: `Export ${format.toUpperCase()}` },
    );
    if (!bg) return;
    const baseName = (this.uri.path.split('/').pop() ?? 'diagram').replace(/\.[^.]+$/, '');
    const name = this.blockIndex < 0 ? baseName : `${baseName}-${this.blockIndex + 1}`;
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(this.uri, '..', `${name}.${format}`),
      filters: format === 'png' ? { 'PNG image': ['png'] } : { 'SVG image': ['svg'] },
    });
    if (!target) return;
    const result = await this.requestExport({ type: 'export', format, width, background: bg.value });
    if (result.error || !result.data) {
      void vscode.window.showErrorMessage(`Export failed: ${result.error ?? 'no data'}`);
      return;
    }
    const bytes = format === 'png' ? Buffer.from(result.data, 'base64') : Buffer.from(result.data, 'utf8');
    await vscode.workspace.fs.writeFile(target, bytes);
    void vscode.window.showInformationMessage(`Diagram exported to ${vscode.workspace.asRelativePath(target)}.`);
  }

  show(): void {
    this.panel.reveal(undefined, true);
  }

  dispose(): void {
    if (!DiagramPanel.panels.delete(this)) return;
    if (this.timer) clearTimeout(this.timer);
    if (DiagramPanel.active === this) DiagramPanel.active = undefined;
    this.error = undefined;
    const rest = DiagramPanel.forDocument(this.uri).flatMap((p) => (p.error ? [p.error] : []));
    DiagramPanel.diagnostics.set(this.uri, rest);
    for (const d of this.disposables) d.dispose();
    this.panel.dispose();
    DiagramPanel.onActiveChange();
  }
}
