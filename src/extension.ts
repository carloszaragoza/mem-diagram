import * as vscode from 'vscode';
import { findMermaidBlocks } from './host/blocks.ts';
import { DiagramPanel, VIEW_TYPE } from './host/panel.ts';

declare const __MERMAID_VERSION__: string;

/** Shows "Open diagram" above each ```mermaid block of a Markdown file (FR-1). */
class MermaidBlockLenses implements vscode.CodeLensProvider {
  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    return findMermaidBlocks(doc.getText()).map((b, i) => {
      const range = new vscode.Range(b.fenceLine, 0, b.fenceLine, 0);
      return new vscode.CodeLens(range, { title: 'Open diagram', command: 'mermaidDiagram.openToSide', arguments: [doc.uri, i] });
    });
  }
}

function isMarkdown(doc: vscode.TextDocument): boolean {
  return doc.languageId === 'markdown' || /\.(md|markdown)$/i.test(doc.uri.path);
}

async function openToSide(context: vscode.ExtensionContext, uriArg?: unknown, blockArg?: unknown): Promise<void> {
  const active = vscode.window.activeTextEditor;
  const uri = uriArg instanceof vscode.Uri ? uriArg : active?.document.uri;
  if (!uri) {
    void vscode.window.showInformationMessage('Open a Mermaid or Markdown file first.');
    return;
  }
  const doc = await vscode.workspace.openTextDocument(uri);
  let blockIndex = -1;
  if (isMarkdown(doc)) {
    const blocks = findMermaidBlocks(doc.getText());
    if (typeof blockArg === 'number') blockIndex = blockArg;
    else {
      // From the command palette: the block under the cursor, or the first one.
      const offset = active?.document.uri.toString() === uri.toString() ? doc.offsetAt(active.selection.active) : -1;
      const under = blocks.findIndex((b) => offset >= b.start && offset <= b.end);
      blockIndex = under >= 0 ? under : 0;
    }
    if (!blocks[blockIndex]) {
      void vscode.window.showInformationMessage('This Markdown file has no ```mermaid block.');
      return;
    }
  }
  const existing = DiagramPanel.find(uri, blockIndex);
  if (existing) {
    existing.show();
    return;
  }
  // Pin a preview tab: when VS Code replaces a preview tab, the diagram would close with it.
  if (vscode.window.activeTextEditor?.document.uri.toString() === uri.toString()) {
    await vscode.commands.executeCommand('workbench.action.keepEditor');
  }
  const column = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString())?.viewColumn;
  DiagramPanel.create(context.extensionUri, uri, blockIndex, column);
}

async function exportActive(format: 'png' | 'svg'): Promise<void> {
  const panel = DiagramPanel.active ?? [...DiagramPanel.panels].pop();
  if (!panel) {
    void vscode.window.showInformationMessage('Open a diagram first.');
    return;
  }
  await panel.exportDiagram(format);
}

/** What activate returns; used by the integration tests. */
export interface ExtensionApi {
  panels(): DiagramPanel[];
}

export function activate(context: vscode.ExtensionContext): ExtensionApi {
  DiagramPanel.diagnostics = vscode.languages.createDiagnosticCollection('mermaid');
  DiagramPanel.onActiveChange = () => void vscode.commands.executeCommand('setContext', 'mermaidDiagram.panelActive', !!DiagramPanel.active);

  context.subscriptions.push(
    DiagramPanel.diagnostics,
    vscode.commands.registerCommand('mermaidDiagram.openToSide', (uri?: unknown, block?: unknown) => openToSide(context, uri, block)),
    vscode.commands.registerCommand('mermaidDiagram.exportPng', () => exportActive('png')),
    vscode.commands.registerCommand('mermaidDiagram.exportSvg', () => exportActive('svg')),
    vscode.commands.registerCommand('mermaidDiagram.showVersion', () =>
      vscode.window.showInformationMessage(`Mermaid Diagram Editor renders with Mermaid ${__MERMAID_VERSION__}.`),
    ),
    vscode.languages.registerCodeLensProvider({ language: 'markdown' }, new MermaidBlockLenses()),

    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length === 0) return;
      for (const p of DiagramPanel.forDocument(e.document.uri)) p.scheduleUpdate();
    }),
    vscode.window.onDidChangeTextEditorSelection((e) => {
      for (const p of DiagramPanel.forDocument(e.textEditor.document.uri)) p.cursorMoved(e.textEditor);
    }),
    // Closing the file's last tab closes its diagram.
    vscode.window.tabGroups.onDidChangeTabs((e) => {
      if (e.closed.length === 0) return;
      const open = new Set<string>();
      for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) if (tab.input instanceof vscode.TabInputText) open.add(tab.input.uri.toString());
      }
      for (const p of [...DiagramPanel.panels]) if (!open.has(p.uri.toString())) p.dispose();
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      for (const { oldUri, newUri } of e.files) {
        for (const p of DiagramPanel.forDocument(oldUri)) {
          DiagramPanel.diagnostics.delete(oldUri);
          p.uri = newUri;
          p.updateTitle();
          p.scheduleUpdate();
        }
      }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      for (const p of DiagramPanel.panels) p.scheduleUpdate();
    }),
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: unknown) {
        const s = state as { uri?: string; blockIndex?: number } | undefined;
        if (!s?.uri) {
          panel.dispose();
          return;
        }
        panel.webview.options = DiagramPanel.webviewOptions(context.extensionUri);
        new DiagramPanel(context.extensionUri, panel, vscode.Uri.parse(s.uri), s.blockIndex ?? -1, undefined);
      },
    }),
    { dispose: () => [...DiagramPanel.panels].forEach((p) => p.dispose()) },
  );
  return { panels: () => [...DiagramPanel.panels] };
}

export function deactivate(): void {}
