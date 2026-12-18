// Shared browser harness: serves the webview page with the extension's real
// HTML and content security policy, and stubs the VS Code webview API.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { makeNonce, webviewHtml } from '../../src/host/html.ts';

export const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const fixture = (name) => readFileSync(join(root, 'test/fixtures', name), 'utf8');
const CHROME =
  process.env.CHROME_PATH ??
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);

export async function startHarness() {
  assert.ok(CHROME, 'Set CHROME_PATH to a Chrome or Chromium executable.');
  const nonce = makeNonce();
  const consoleErrors = [];
  let base;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === '/') {
      let html = webviewHtml(
        { cspSource: base, mermaidJs: `${base}/dist/mermaid.min.js`, webviewJs: `${base}/dist/webview.js`, css: `${base}/media/webview.css` },
        nonce,
      );
      // Stub of the VS Code webview API, loaded before the page's scripts.
      html = html.replace(
        '<script nonce',
        `<script nonce="${nonce}">window.__posted=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.__posted.push(m),getState:()=>undefined,setState:()=>{}});</script>\n<script nonce`,
      );
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html);
      return;
    }
    const file = join(root, url.pathname);
    if (!file.startsWith(root) || !existsSync(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const types = { '.js': 'text/javascript', '.css': 'text/css' };
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 800 });
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(base + '/');
  await page.waitForFunction(() => window.__posted.some((m) => m.type === 'ready'));

  let version = 0;
  async function render(text, extra = {}) {
    const v = ++version;
    await page.evaluate(
      (msg) => {
        window.__posted.length = 0;
        window.postMessage(msg, '*');
      },
      { type: 'render', text, version: v, lineOffset: 0, readOnly: false, title: 't', restore: { uri: 'file:///x.mmd', blockIndex: -1 }, ...extra },
    );
    await page.waitForFunction((v) => window.__posted.some((m) => m.type === 'rendered' && m.version === v), {}, v);
    return page.evaluate((v) => window.__posted.find((m) => m.type === 'rendered' && m.version === v), v);
  }
  const posted = (type) => page.evaluate((t) => window.__posted.filter((m) => m.type === t), type);
  const close = async () => {
    await browser.close();
    server.close();
  };
  return { page, render, posted, consoleErrors, close };
}
