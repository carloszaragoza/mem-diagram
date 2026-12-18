/**
 * The diagram webview's HTML. Kept free of the vscode API so tests can load
 * the same page, with the same content security policy, in a browser.
 */
export interface WebviewUris {
  cspSource: string;
  mermaidJs: string;
  webviewJs: string;
  css: string;
}

export function webviewHtml(uris: WebviewUris, nonce: string): string {
  const csp = [
    "default-src 'none'",
    `img-src ${uris.cspSource} data: blob:`,
    // Mermaid writes a <style> element and inline style attributes into its SVG.
    `style-src ${uris.cspSource} 'unsafe-inline'`,
    `font-src ${uris.cspSource} data:`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uris.css}">
<title>Mermaid diagram</title>
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
<div id="toolbar" role="toolbar" aria-label="Diagram">
  <button id="btn-fit" title="Fit to window (F)">Fit</button>
  <button id="btn-100" title="Actual size (0)">100%</button>
  <button id="btn-out" title="Zoom out (-, Cmd+scroll, pinch)" aria-label="Zoom out">−</button>
  <button id="btn-in" title="Zoom in (+)" aria-label="Zoom in">+</button>
  <span class="sep"></span>
  <button id="btn-svg" title="Export as SVG">Export SVG</button>
  <button id="btn-png" title="Export as PNG">Export PNG</button>
  <span id="status" role="status" aria-live="polite"></span>
</div>
<div id="error" role="alert" hidden></div>
<div id="viewport" tabindex="0" aria-label="Diagram. Click an element to select its code; double-click text to edit it.">
  <div id="stage"></div>
  <div id="tooltip" hidden></div>
</div>
<script nonce="${nonce}" src="${uris.mermaidJs}"></script>
<script nonce="${nonce}" src="${uris.webviewJs}"></script>
</body>
</html>`;
}

export function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
