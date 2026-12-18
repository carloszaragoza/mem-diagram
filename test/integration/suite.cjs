// Integration suite, run inside VS Code by test/integration/run.mjs.
const vscode = require('vscode');
const assert = require('node:assert/strict');

const ws = () => vscode.workspace.workspaceFolders[0].uri;
const file = (name) => vscode.Uri.joinPath(ws(), name);

async function waitFor(what, fn, timeout = 20000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

let api;
const panelFor = (uri, block = -1) => api.panels().find((p) => p.uri.toString() === uri.toString() && p.blockIndex === block);
const rendered = (panel, doc) => waitFor(`render of version ${doc.version}`, () => panel.lastVersion === doc.version);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('a .mmd file opens as Mermaid and its diagram renders beside it (FR-1, FR-4)', async () => {
  const doc = await vscode.workspace.openTextDocument(file('sequence-blocks.mmd'));
  assert.equal(doc.languageId, 'mermaid');
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  await vscode.commands.executeCommand('mermaidDiagram.openToSide');
  const panel = await waitFor('panel', () => panelFor(doc.uri));
  await rendered(panel, doc);
  assert.equal(panel.panel.title, 'Diagram: sequence-blocks.mmd');
  assert.equal(panel.panel.viewColumn, vscode.ViewColumn.Two);
  assert.deepEqual(vscode.languages.getDiagnostics(doc.uri), []);
});

test('a syntax error becomes a diagnostic on its line and clears when fixed (FR-5)', async () => {
  const doc = await vscode.workspace.openTextDocument(file('sequence-blocks.mmd'));
  const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  const line = doc.lineCount - 1;
  await editor.edit((e) => e.insert(new vscode.Position(line, 0), '  A->>>: broken\n'));
  const diags = await waitFor('diagnostic', () => {
    const d = vscode.languages.getDiagnostics(doc.uri);
    return d.length > 0 && d;
  });
  assert.equal(diags[0].range.start.line, line);
  assert.equal(diags[0].source, 'Mermaid');
  await editor.edit((e) => e.delete(new vscode.Range(line, 0, line + 1, 0)));
  await waitFor('diagnostic cleared', () => vscode.languages.getDiagnostics(doc.uri).length === 0);
});

test("an edit on the diagram changes only the text; undo from the diagram runs VS Code's undo on the code (FR-10 to FR-12)", async () => {
  const doc = await vscode.workspace.openTextDocument(file('sequence-blocks.mmd'));
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  const panel = panelFor(doc.uri);
  await rendered(panel, doc);
  const before = doc.getText();
  const start = before.indexOf('Open page');
  await panel.onMessage({
    type: 'edit',
    version: doc.version,
    slot: { range: { start, end: start + 'Open page'.length }, flavor: 'seqText' },
    value: 'Open the page; now #1',
  });
  const after = doc.getText();
  assert.equal(after, before.replace('Open page', 'Open the page#59; now #35;1'));
  await rendered(panel, doc);
  if (process.env.EXTENSION_PATH) {
    // Loaded from another folder, the extension gets its own copy of the vscode
    // API, so this test cannot intercept its commands.
    console.log('    (undo check skipped: the extension was loaded from EXTENSION_PATH)');
    const ed = vscode.window.visibleTextEditors.find((e) => e.document === doc);
    await ed.edit((e) => e.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), before));
    await rendered(panel, doc);
    return;
  }
  // VS Code's undo only acts on a focused window, which a test window is not.
  // So this checks that the host focuses the linked editor and runs 'undo'
  // there; the undo itself is VS Code's.
  const calls = [];
  const original = vscode.commands.executeCommand;
  vscode.commands.executeCommand = async (id, ...args) => {
    if (id === 'undo' || id === 'redo') {
      calls.push({ id, active: vscode.window.activeTextEditor?.document.uri.toString() });
      return undefined;
    }
    return original.call(vscode.commands, id, ...args);
  };
  try {
    await panel.onMessage({ type: 'undo' });
    await panel.onMessage({ type: 'redo' });
  } finally {
    vscode.commands.executeCommand = original;
  }
  assert.deepEqual(calls, [
    { id: 'undo', active: doc.uri.toString() },
    { id: 'redo', active: doc.uri.toString() },
  ]);
  const editor = vscode.window.visibleTextEditors.find((e) => e.document === doc);
  await editor.edit((e) => e.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), before));
  await rendered(panel, doc);
  // An edit against an older version is refused.
  await panel.onMessage({ type: 'edit', version: doc.version - 1, slot: { range: { start, end: start + 4 }, flavor: 'seqText' }, value: 'x' });
  assert.equal(doc.getText(), before);
});

test('clicking an element selects its code in the editor (FR-7, FR-8)', async () => {
  const doc = await vscode.workspace.openTextDocument(file('sequence-blocks.mmd'));
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  const panel = panelFor(doc.uri);
  await rendered(panel, doc);
  const text = doc.getText();
  const stmt = 'W->>U: Show empty state';
  const start = text.indexOf(stmt);
  await panel.onMessage({ type: 'reveal', version: doc.version, range: { start, end: start + stmt.length }, flash: true });
  const editor = vscode.window.visibleTextEditors.find((e) => e.document === doc);
  assert.equal(doc.getText(editor.selection), stmt);
});

test('PNG export works in the VS Code webview (FR-17)', async () => {
  const doc = await vscode.workspace.openTextDocument(file('flowchart.mmd'));
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  await vscode.commands.executeCommand('mermaidDiagram.openToSide');
  const panel = await waitFor('panel', () => panelFor(doc.uri));
  await rendered(panel, doc);
  const res = await panel.requestExport({ type: 'export', format: 'png', width: 640, background: 'transparent' });
  assert.equal(res.error, undefined, res.error);
  const bytes = Buffer.from(res.data, 'base64');
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  assert.equal(bytes.readUInt32BE(16), 640);
});

test('Markdown: a code lens per block; a block edit leaves the rest of the file byte-identical (FR-1, FR-2)', async () => {
  const uri = file('notes.md');
  const content = '# Notes\r\n\r\n```mermaid\r\nflowchart LR\r\n  A[One] --> B\r\n```\r\n\r\nText between.\r\n\r\n```mermaid\r\nsequenceDiagram\r\n  A->>B: hi\r\n```\r\n';
  await vscode.workspace.fs.writeFile(uri, Buffer.from(content));
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri);
  const ours = lenses.filter((l) => l.command?.command === 'mermaidDiagram.openToSide');
  assert.deepEqual(ours.map((l) => l.range.start.line), [2, 9]);
  await vscode.commands.executeCommand(ours[1].command.command, ...ours[1].command.arguments);
  const panel = await waitFor('block panel', () => panelFor(uri, 1));
  await rendered(panel, doc);
  assert.equal(panel.panel.title, 'Diagram: notes.md #2');
  // Offsets from the webview are relative to the block's text.
  const blockStart = content.indexOf('sequenceDiagram');
  const rel = content.indexOf('hi') - blockStart;
  await panel.onMessage({ type: 'edit', version: doc.version, slot: { range: { start: rel, end: rel + 2 }, flavor: 'seqText' }, value: 'hello' });
  assert.equal(doc.getText(), content.replace('A->>B: hi', 'A->>B: hello'));
  await vscode.commands.executeCommand('workbench.action.files.save');
  const saved = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString();
  assert.equal(saved, content.replace('A->>B: hi', 'A->>B: hello'));
});

test('a color from the diagram is written as Mermaid syntax and still renders (FR-13)', async () => {
  const doc = await vscode.workspace.openTextDocument(file('sequence-blocks.mmd'));
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  const panel = panelFor(doc.uri);
  await rendered(panel, doc);
  const before = doc.getText();
  await panel.onMessage({ type: 'color', version: doc.version, key: 'note:0', scope: 'kind', color: '#d4edda' });
  assert.match(doc.getText(), /theme: base # was: \(none\)\n  themeVariables:\n    noteBkgColor: "#d4edda"/);
  await rendered(panel, doc);
  assert.deepEqual(vscode.languages.getDiagnostics(doc.uri), []);
  await panel.onMessage({ type: 'color', version: doc.version, key: 'note:0', scope: 'kind', color: null });
  assert.equal(doc.getText(), before);
  await rendered(panel, doc);
});

test("closing the file's tab closes its diagram", async () => {
  const uri = file('flowchart.mmd');
  assert.ok(panelFor(uri));
  const tab = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString());
  await vscode.window.tabGroups.close(tab);
  await waitFor('panel closed', () => !panelFor(uri));
});

exports.run = async function run() {
  const ext = vscode.extensions.getExtension('carlos-zaragoza.mermaid-diagram-editor');
  api = await ext.activate();
  const failures = [];
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  ✔ ${t.name}`);
    } catch (err) {
      failures.push(t.name);
      console.log(`  ✖ ${t.name}\n    ${String(err && err.stack ? err.stack : err).split('\n').slice(0, 6).join('\n    ')}`);
    }
  }
  console.log(`\n${tests.length - failures.length} passed, ${failures.length} failed`);
  if (failures.length) throw new Error(`${failures.length} integration test(s) failed`);
};
