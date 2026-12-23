// Run with node --import tsx tests/review-performance.mjs in each checkout.
// These measure individual operations in process, excluding paint and HTTP.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReviewModel } from '../src/review.ts';
import { buildPrompt } from '../src/prompt.ts';
import { WorkspaceStore } from '../server/workspace.js';
import { cycleRoute } from '../server/cycle-api.js';

async function measure(label, run, count = 11) {
  const times = [];
  for (let i = 0; i <= count; i++) {
    const start = performance.now();
    await run(i);
    times.push(performance.now() - start);
  }
  const first = times.shift();
  const median = times.sort((a, b) => a - b)[Math.floor(count / 2)];
  console.log(`${label} — first ${first.toFixed(3)} ms, warm median ${median.toFixed(3)} ms (n=${count})`);
}

const sections = Array.from({ length: 5000 }, (_, i) => ({
  id: 's' + i, path: 'src/demo-' + i + '.ts', role: 'Code',
  lines: [{ type: 'add', new: 1, old: null, text: 'const x = 1' }],
}));
const dataset = { repo: { path: '/fixture', branch: 'main' }, version: 'v1', groups: [], sections };
const model = createReviewModel(dataset);
const initial = { ...model.createReview(), reviewed: sections.slice(0, 2500).map(s => s.id), query: 'demo-' };
await measure('100 filtered navigation steps across 5000 sections', () => {
  let state = initial;
  for (let i = 1; i <= 100; i++) {
    state = model.reduceReview(state, { type: 'next' });
    assert.equal(model.getProgress(state).reviewed, 2500);
    assert.equal(model.getVisibleSections(state).length, 5000);
    assert.equal(model.getActiveSection(state).id, sections[i].id);
  }
});

const comments = sections.slice(-1000).map(({ id, path }) => ({
  id: 'c' + id, path, text: 'Check this change', intent: 'note', section: { id, hunk: '@@', version: 'v1' },
}));
const selection = { includeGeneral: false, paths: comments.map(c => c.path) };
await measure('Prompt with 1000 comments across 5000 sections', () => {
  const text = buildPrompt(dataset, { general: '', comments }, selection);
  assert.equal(text.match(/Check this change/g).length, 1000);
  assert.ok(!text.includes('rechecking'));
});

const dir = await mkdtemp(join(tmpdir(), 'ordiff-read-'));
const store = new WorkspaceStore();
try {
  execFileSync('git', ['init', '-q', dir]);
  await writeFile(join(dir, 'lines.ts'), 'export const change = true;\n'.repeat(20000));
  const { repositoryId, comparisonId, version, files } = await store.connect(dir);
  const url = new URL(`http://localhost/api/snapshots/${version}/files/${files[0].id}/text`);
  url.search = new URLSearchParams({ repositoryId, comparisonId, limit: 200 });
  await measure('Read and serialize 200 of 20000 lines', async i => {
    url.searchParams.set('start', i * 200 + 1);
    let page;
    await cycleRoute(store, { method: 'GET' }, url, {}, (code, body) => {
      assert.equal(code, 200);
      page = body;
    });
    assert.equal(page.lines.length, 200);
    assert.equal(page.totalLines, 20000);
    assert.equal(page.lines[0].number, i * 200 + 1);
    JSON.stringify(page);
  }, 31);
} finally {
  await store.close();
  await rm(dir, { recursive: true, force: true });
}
