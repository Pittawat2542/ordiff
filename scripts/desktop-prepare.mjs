import { cp, mkdir, readFile, writeFile, rm, chmod } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { build } from 'vite';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Desktop packaging currently supports Apple Silicon macOS.');
const cache = join(root, '.desktop-cache');
const resources = join(root, 'src-tauri/resources');
const binaries = join(root, 'src-tauri/binaries');
const version = '24.22.2';
const archive = `node-v${version}-darwin-arm64.tar.gz`;
const sha256 = 'aa9549349e47dffaa42dcf95d6e06ade8c4bdafc980979883b88767670df385a';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
await mkdir(cache, { recursive: true });
await mkdir(binaries, { recursive: true });
const tarball = join(cache, archive);
let bytes;
try { bytes = await readFile(tarball); } catch { /* Download once, verify on every build. */ }
if (!bytes || digest(bytes) !== sha256) {
  console.log(`Downloading official Node ${version} for macOS ARM64…`);
  const response = await fetch(`https://nodejs.org/dist/v${version}/${archive}`, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Node download failed: HTTP ${response.status}`);
  bytes = Buffer.from(await response.arrayBuffer());
  if (digest(bytes) !== sha256) throw new Error('Node runtime checksum mismatch.');
  await writeFile(tarball, bytes);
}
execFileSync('/usr/bin/tar', ['-xzf', tarball, '-C', cache]);
const nodeDir = join(cache, `node-v${version}-darwin-arm64`);
await cp(join(nodeDir, 'bin/node'), join(binaries, 'node-aarch64-apple-darwin'));
await chmod(join(binaries, 'node-aarch64-apple-darwin'), 0o755);
await rm(resources, { recursive: true, force: true });

// Keep the server and its lazy import boundaries intact. Bundle only the
// dependency exports it uses, from the same installation as the UI.
const modules = join(resources, 'node_modules');
const dependencies = {
  '@modelcontextprotocol/server': { '.': 'McpServer', './stdio': 'serveStdio' },
  zod: { './v4': 'array, boolean, discriminatedUnion, enum, literal, number, object, record, string, tuple' },
  'mdast-util-from-markdown': { '.': 'fromMarkdown' },
  'word-extractor': { '.': 'default' },
};
const input = {};
for (const [pkg, entries] of Object.entries(dependencies)) {
  const exports = {};
  await mkdir(join(modules, pkg), { recursive: true });
  for (const [key, names] of Object.entries(entries)) {
    const name = key === '.' ? 'index' : key.slice(2);
    exports[key] = `./${name}.mjs`;
    input[`${pkg}/${name}`] = `data:text/javascript,export { ${names} } from "${pkg}${key.slice(1)}"`;
  }
  await writeFile(join(modules, pkg, 'package.json'), JSON.stringify({ exports }));
}
await build({
  root, configFile: false, publicDir: false, ssr: { noExternal: true },
  build: {
    ssr: true, target: 'node24', minify: true, outDir: modules, emptyOutDir: false,
    license: { fileName: 'LICENSE.md' },
    rolldownOptions: { input, output: { entryFileNames: '[name].mjs', chunkFileNames: 'chunks/[name]-[hash].mjs' } },
  },
});
for (const dir of ['dist', 'server', 'shared'])
  await cp(join(root, dir), join(resources, dir), { recursive: true });
await cp(join(nodeDir, 'LICENSE'), join(resources, 'NODE-LICENSE'));
await writeFile(join(resources, 'package.json'), JSON.stringify({ name: 'ordiff-runtime', private: true, type: 'module' }));
console.log(`Prepared desktop resources in ${resolve(resources)}`);
