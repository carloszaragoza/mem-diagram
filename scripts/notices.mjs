// Writes THIRD_PARTY_NOTICES.md: the license of every package bundled into
// the extension (yaml in the host bundle; mermaid and its whole dependency
// tree in dist/mermaid.min.js). Run by `npm run package`.
import { readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';

const root = join(dirname(new URL(import.meta.url).pathname), '..');
const seen = new Map();

function pkgDir(name, from) {
  const req = createRequire(join(from, 'package.json'));
  let dir;
  try { dir = dirname(req.resolve(`${name}/package.json`)); } catch {
    // Packages whose "exports" hide package.json: walk node_modules upward.
    for (let d = from; ; d = dirname(d)) {
      const c = join(d, 'node_modules', name);
      if (existsSync(join(c, 'package.json'))) { dir = c; break; }
      if (d === dirname(d)) break;
    }
  }
  return dir;
}

function walk(name, from) {
  const dir = pkgDir(name, from);
  if (!dir) throw new Error(`cannot find ${name}`);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const id = `${pkg.name}@${pkg.version}`;
  if (seen.has(id)) return;
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  seen.set(id, { name: pkg.name, version: pkg.version, license: pkg.license ?? '(see text)', text: file ? readFileSync(join(dir, file), 'utf8').trim() : '' });
  for (const dep of Object.keys(pkg.dependencies ?? {})) walk(dep, dir);
}

walk('yaml', root);
walk('mermaid', root);

const entries = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
let out = '# Third-party notices\n\nThis extension bundles the following open-source packages. Each is used, unmodified, under its own license, reproduced below. The source code of each one is available from the npm registry at https://www.npmjs.com/package/<name>.\n\n';
for (const e of entries) out += `- ${e.name} ${e.version} (${e.license})\n`;
for (const e of entries) {
  out += `\n---\n\n## ${e.name} ${e.version}\n\nLicense: ${e.license}\n\n`;
  out += e.text ? '```\n' + e.text + '\n```\n' : '_The package ships no license file; its package.json declares the license above._\n';
}
writeFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), out);
console.log(`THIRD_PARTY_NOTICES.md: ${entries.length} packages, ${entries.filter((e) => !e.text).length} without a license file`);
