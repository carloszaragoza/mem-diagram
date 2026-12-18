# Mermaid Diagram Editor for VS Code

Shows a live Mermaid diagram beside its code. A change on either side updates the other: click the diagram to jump to the code, edit text on the diagram, and recolor elements with a right-click. Everything is written back to the file as plain Mermaid, so it still works with git, the Mermaid CLI and the repo's `docs/` folder.

Two-way editing covers **sequence diagrams** and **flowcharts**. Other Mermaid diagram types render in the view, but can't be edited from it.

## Install

The extension is shared inside the team as a `.vsix` file:

1. In VS Code, open the Extensions view.
2. Open the `…` menu and choose **Install from VSIX…**.
3. Pick `mermaid-diagram-editor-<version>.vsix`.

No account or network is needed. Mermaid 12.4.1 is bundled. That's the version `@mermaid-js/mermaid-cli` 12.2.0 uses, so the view and `mmdc` render the same way.

## Use

| To | Do |
| --- | --- |
| Open the diagram of a `.mermaid` or `.mmd` file | Click the preview button in the editor title bar, or run **Mermaid: Open Diagram to the Side** (`Cmd+K V` / `Ctrl+K V`) |
| Open a diagram inside a Markdown file | Click **Open diagram** above its ` ```mermaid ` block |
| Find the code of an element | Click it on the diagram, including the step numbers drawn by `autonumber`. The editor selects that statement and flashes it |
| Find an element from the code | Put the cursor on its statement. The diagram highlights it; for a participant, its messages are highlighted too |
| See an element's line | Hover over it |
| Edit text | Double-click a message, note, block label, participant name, node, edge label or subgraph title. **Enter** saves, **Shift+Enter** adds a line break, **Escape** cancels |
| Undo an edit made on the diagram | `Cmd+Z` / `Ctrl+Z` in the editor: every diagram edit is one step in its undo history. Pressing it with the diagram focused passes the undo to the editor (not yet checked by hand; see Limits) |
| Change a color | Right-click an element, then **Edit color…**. **Reset color** removes it again |
| Zoom and pan | Mouse wheel or pinch to zoom, drag to pan; **Fit** (`F`), **100%** (`0`), `+` and `-` |
| Export | **Export SVG** / **Export PNG** in the toolbar, or the **Mermaid: Export Diagram as…** commands |

### What a color change writes

| Element | This element | All of its kind |
| --- | --- | --- |
| Sequence `rect` block | its `rect rgb(…)` values | every `rect` line |
| Sequence participant, note, message line, block label | not possible in Mermaid | a theme variable in the frontmatter `config:` |
| Flowchart node | a `style <id> fill:…` line | `classDef default fill:…` |
| Flowchart edge | a `linkStyle <n> stroke:…` line | `linkStyle default stroke:…` |
| Flowchart subgraph | a `style <id> fill:…` line | a theme variable in the frontmatter `config:` |

Mermaid applies theme variables only with `theme: base`. So recoloring a whole kind through the theme switches the diagram to the base theme, and the color dialog says so first. The old theme is kept in a comment (`theme: base # was: forest`), and resetting the last color brings it back. An existing `%%{init: …}%%` line is updated in place instead of adding frontmatter.

A `linkStyle` number counts edges in the order they are written. If you add an edge above it in the code, the number then points to a different edge.

### What stays as it is

- Only the edited part of a line changes. Arrows, ids, indentation, line endings and the rest of the file are kept, as is every byte outside the block in a Markdown file.
- Text that would break Mermaid is written with Mermaid's entity codes: `;` becomes `#59;` and `#` becomes `#35;`. A flowchart label with brackets or other special characters is put in quotes. The inline editor shows the plain characters.
- While the code has a syntax error, the last good diagram stays on screen, dimmed. The error appears on its line and in the Problems panel, and editing on the diagram is paused.
- In Restricted Mode (an untrusted workspace), the diagram is read-only.

## Limits

- Click-to-code relies on matching what Mermaid draws to the statements in the code. If some syntax isn't recognized, such as a rare arrow type, the matching turns itself off for that diagram rather than pointing at the wrong line, and the toolbar says why.
- `box` participant groups are drawn but can't be clicked or recolored yet.
- Syntax errors are reported while the diagram view is open.
- `Cmd+Z` / `Ctrl+Z` with the diagram focused: the tests check that the extension runs VS Code's Undo on the linked editor. A test window cannot take real key presses, though, so it has not yet been confirmed that one press undoes exactly one step. If it undoes nothing or two steps, use `Cmd+Z` in the editor.

## Develop

Requires Node 20 or later and Google Chrome, for the browser tests.

```sh
npm install
npm run build          # bundles dist/extension.js, dist/webview.js and copies mermaid.min.js
npm test               # typecheck, build, unit tests, browser tests of the webview
npm run test:integration   # runs the extension inside an isolated VS Code
CORPUS_DIRS=/path/to/diagrams npm run test:corpus   # every diagram in those folders must render and map to its code
npm run package        # writes dist-vsix/mermaid-diagram-editor-<version>.vsix
```

Press `F5` in VS Code with this folder open to try the extension in a development window.

To use other browser or VS Code binaries, set:
- `CHROME_PATH` for the browser tests;
- `VSCODE_PATH` for the integration tests (by default they use the installed VS Code, with its own user-data and extensions folders).

### Layout

| Path | What it is |
| --- | --- |
| `src/core/` | Pure TypeScript shared by both sides: lexers that map each element to its character range, alignment with Mermaid's own parse, text escaping, color edits |
| `src/webview/` | The diagram view: rendering, matching SVG elements to the code, click, hover, inline edit, color menu, zoom, export |
| `src/host/` | The VS Code side: the diagram panel, Markdown blocks, edits, diagnostics |
| `test/unit/` | Lexer, escaping and color-edit tests (`node --test`) |
| `test/e2e/` | The webview in headless Chrome, with the extension's content security policy |
| `test/integration/` | The extension inside VS Code |
| `test/fixtures/` | Sample diagrams, including a 100-step sequence diagram |

### Upgrading Mermaid

Update the pinned `mermaid` version in `package.json` to match the `mermaid-cli` version the repo uses. Then run `npm test` and `npm run test:integration`. The browser tests check that every element of the fixture diagrams still maps to its code.
