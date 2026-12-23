import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, startApi, testRepository } from './fixtures.js';
import { WorkspaceStore } from '../server/workspace.js';

const png = revision => Buffer.from([137, 80, 78, 71, 0, revision]);
const guide = title => `# ${title} guide\n\nUnchanged context.\n\n![Diagram](unchanged.svg)\n`;

async function fixture(t) {
  const root = await testRepository(t);
  await writeFile(join(root, 'image.png'), png(1));
  await writeFile(join(root, 'guide.md'), guide('Original'));
  await writeFile(join(root, 'unchanged.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><text>Original diagram</text></svg>');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'original files');
  await writeFile(join(root, 'image.png'), png(2));
  await writeFile(join(root, 'guide.md'), guide('Updated'));
  const store = new WorkspaceStore();
  await store.connect(root);
  const url = await startApi(t, store);
  const file = (path, query = {}, headers) => {
    const { sections, version } = store.snapshot();
    const sectionId = sections.find(item => item.path === path).id;
    const params = new URLSearchParams({ sectionId, version, side: 'after', ...query });
    return fetch(`${url}/api/file?${params}`, { headers });
  };
  return { root, store, file };
}

test('previews expose original and working image bytes without changing Git files', async t => {
  const { root, store, file } = await fixture(t);
  const section = store.snapshot().sections.find(item => item.path === 'image.png');
  assert.ok(section.file, 'binary sections expose preview metadata');
  assert.equal(section.file.kind, 'image');
  assert.equal(section.file.mimeType, 'image/png');
  const before = git(root, 'status', '--porcelain');
  const original = await file('image.png', { side: 'before' });
  assert.equal(original.status, 200);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), png(1));
  const current = await file('image.png');
  assert.equal(current.status, 200);
  assert.equal(current.headers.get('content-type'), 'image/png');
  assert.match(current.headers.get('content-disposition'), /attachment/);
  assert.match(current.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(Buffer.from(await current.arrayBuffer()), png(2));
  assert.equal(git(root, 'status', '--porcelain'), before);
});

test('same-size binary edits change the diff version and section identifier', async t => {
  const { root, store } = await fixture(t);
  await writeFile(join(root, 'new.png'), png(2));
  let previous = await store.refresh();
  for (const path of ['image.png', 'new.png']) {
    const sectionId = snapshot => snapshot.sections.find(item => item.path === path).id;
    await writeFile(join(root, path), png(3));
    const next = await store.refresh();
    assert.notEqual(next.version, previous.version, path);
    assert.notEqual(sectionId(next), sectionId(previous), path);
    previous = next;
  }
});

test('preview requests reject stale bytes, stale versions, unknown sections, and cross-site access', async t => {
  const { root, file } = await fixture(t);
  assert.equal((await file('image.png', {}, { Origin: 'https://unrelated.example' })).status, 403);
  assert.equal((await file('image.png', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await file('image.png', { sectionId: '../../secret' })).status, 404);
  assert.equal((await file('image.png', { version: 'stale' })).status, 409);
  await writeFile(join(root, 'image.png'), png(9));
  assert.equal((await file('image.png')).status, 409);
});

test('deleted files retain their original preview and symlink replacements are never followed', async t => {
  const { root, store, file } = await fixture(t);
  await rm(join(root, 'image.png'));
  await store.refresh();
  assert.equal((await file('image.png', { side: 'before' })).status, 200);
  assert.equal((await file('image.png')).status, 404);
  await writeFile(join(root, 'image.png'), Buffer.from([0, 2]));
  await store.refresh();
  await rm(join(root, 'image.png'));
  await symlink(join(root, 'guide.md'), join(root, 'image.png'));
  assert.equal((await file('image.png')).status, 403);
  await mkdir(join(root, 'nested'));
  await writeFile(join(root, 'nested/image.png'), Buffer.from([0, 3]));
  await store.refresh();
  await rm(join(root, 'nested'), { recursive: true });
  await symlink(tmpdir(), join(root, 'nested'));
  assert.equal((await file('nested/image.png')).status, 403);
});

test('Markdown previews include the full file and restrict images to referenced resources', async t => {
  const { root, file } = await fixture(t);
  const response = await file('guide.md');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), guide('Updated'));
  const request = resource => file('guide.md', { resource });
  const image = await request('unchanged.svg');
  assert.equal(image.status, 200);
  assert.match(image.headers.get('content-type'), /image\/svg/);
  assert.match(await image.text(), /Original diagram/);
  assert.equal((await request('image.png')).status, 403);
  assert.equal((await request('../outside.png')).status, 403);
  assert.equal((await request('https://example.com/image.png')).status, 403);
  await writeFile(join(root, 'unchanged.svg'), '<svg>Changed diagram</svg>');
  assert.equal((await request('unchanged.svg')).status, 409);
});

test('DOC text is extracted locally and oversized previews have a clear limit', async t => {
  const { root, store, file } = await fixture(t);
  const doc = await readFile(new URL('../node_modules/mammoth/test/test-data/single-paragraph.docx', import.meta.url));
  await writeFile(join(root, 'document.doc'), doc);
  await writeFile(join(root, 'large.pdf'), Buffer.alloc(25 * 1024 * 1024 + 1));
  await store.refresh();
  const response = await file('document.doc', { format: 'text' });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'Walking on imported air\n');
  assert.equal((await file('guide.md', { format: 'text' })).status, 400);
  assert.equal((await file('large.pdf')).status, 413);
});
