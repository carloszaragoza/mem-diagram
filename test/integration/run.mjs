// Runs the integration suite in an isolated VS Code: its own user-data and
// extensions folders and a scratch copy of the fixtures, so nothing on the
// machine's own VS Code setup changes.
import { runTests } from '@vscode/test-electron';
import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const scratch = mkdtempSync(join(process.env.TEST_TMPDIR ?? tmpdir(), 'mermaid-diagram-it-'));
const workspace = join(scratch, 'workspace');
cpSync(join(root, 'test/fixtures'), workspace, { recursive: true });

const vscodeExecutablePath =
  process.env.VSCODE_PATH ?? ['/Applications/Visual Studio Code.app/Contents/MacOS/Code', '/Applications/Visual Studio Code.app/Contents/MacOS/Electron'].find(existsSync);

await runTests({
  ...(vscodeExecutablePath ? { vscodeExecutablePath } : {}),
  extensionDevelopmentPath: process.env.EXTENSION_PATH ?? root,
  extensionTestsPath: join(root, 'test/integration/suite.cjs'),
  launchArgs: [
    workspace,
    '--user-data-dir', join(scratch, 'user-data'),
    '--extensions-dir', join(scratch, 'extensions'),
    '--disable-extensions',
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes',
  ],
});
