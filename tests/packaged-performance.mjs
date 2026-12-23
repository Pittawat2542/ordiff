// Run after desktop:verify on an idle Apple Silicon host. No user profile or
// fixed app port. Keep hardware-dependent timing assertions out of npm test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const contents = fileURLToPath(new URL('../src-tauri/target/release/bundle/macos/Ordiff.app/Contents', import.meta.url));
const runtime = join(contents, 'Resources/runtime');

test('desktop JavaScript fits half the 0.5.0 runtime budget', async t => {
  const files = await readdir(runtime, { recursive: true });
  const scripts = files.filter(file => /\.[cm]?js$/.test(file));
  const sizes = await Promise.all(scripts.map(file => stat(join(runtime, file))));
  const bytes = sizes.reduce((sum, file) => sum + file.size, 0);
  t.diagnostic(`Packaged JavaScript: ${bytes} bytes in ${scripts.length} files`);
  assert.ok(bytes <= 11_635_038 / 2, 'Desktop JavaScript exceeds half the 0.5.0 size');
});

async function runBackend(root, state, run) {
  const started = performance.now();
  const child = spawn(join(contents, 'MacOS/node'), [join(runtime, 'server/desktop.js')], {
    cwd: root, stdio: ['pipe', 'pipe', 'inherit'],
    env: {
      PATH: '/usr/bin:/bin', HOME: root, ORDIFF_PORT: '0',
      ORDIFF_DATA_DIR: join(root, state), ORDIFF_UI_DIR: join(runtime, 'dist'),
    },
  });
  const exited = once(child, 'exit');
  try {
    const [line] = await Promise.race([
      once(createInterface({ input: child.stdout }), 'line', { signal: AbortSignal.timeout(20000) }),
      exited.then(() => { throw new Error('Backend exited before startup'); }),
    ]);
    const { url } = JSON.parse(line);
    async function request(path, body) {
      const response = await fetch(url + '/api/' + path, {
        signal: AbortSignal.timeout(30000),
        ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
      const data = await response.json();
      assert.ok(response.ok, data.error);
      return data;
    }
    const { workspace } = await request('workspace');
    return await run({ request, workspace, elapsed: performance.now() - started });
  } finally {
    child.stdin.end();
    const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
    const [code] = await exited;
    clearTimeout(deadline);
    assert.equal(code, 0);
  }
}

test('packaged startup and large-review budgets', { timeout: 120000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ordiff-benchmark-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function fixture(name, count, lines) {
    const path = join(root, name);
    await mkdir(path);
    execFileSync('/usr/bin/git', ['init', '-q', path]);
    for (let i = 0; i < count; i++) {
      await writeFile(join(path, `change-${i}.ts`), 'export const change = true;\n'.repeat(i === 0 ? lines : 1));
    }
    return { path };
  }
  const small = await fixture('small', 40, 1);
  const large = await fixture('large', 500, 20000);
  const results = [];
  function measure(name, samples, percentile, budget) {
    const sorted = samples.toSorted((a, b) => a - b);
    const value = sorted[Math.ceil(sorted.length * percentile) - 1];
    t.diagnostic(`${name}: ${value.toFixed(1)} ms (target ≤ ${budget} ms, n=${samples.length})`);
    if (value > budget) results.push(name);
  }

  await runBackend(root, 'saved', async ({ request }) => {
    const { workspace } = await request('repository', small);
    assert.equal(workspace.files.length, 40);
    await request('agent/plan', {
      repositoryPath: workspace.repo.path, snapshotId: workspace.version,
      groups: [{ id: 'reading', title: 'Read these changes', sections: workspace.sections.map(s => s.id) }],
    });
  });
  for (const state of ['empty', 'saved']) {
    const starts = [];
    for (let i = 0; i < 5; i++) {
      await runBackend(root, state, ({ workspace, elapsed }) => {
        if (state === 'empty') assert.equal(workspace, null);
        else assert.equal(workspace.groups[0].sections.length, 40);
        starts.push(elapsed);
      });
    }
    measure(state + ' median startup', starts, 0.5, state === 'empty' ? 300 : 1000);
  }

  await runBackend(root, 'scale', async ({ request }) => {
    const start = performance.now();
    const { workspace } = await request('repository', large);
    measure('large capture', [performance.now() - start], 1, 10000);
    assert.equal(workspace.files.length, 500);
    assert.equal(workspace.sections[0].lines.length, 20000);
    const saves = [];
    for (const section of workspace.sections.slice(0, 20)) {
      const before = performance.now();
      const result = await request('cycle', {
        action: 'decision', knownSnapshotId: workspace.version,
        repositoryId: workspace.repositoryId, comparisonId: workspace.comparisonId,
        input: {
          passId: workspace.cycle.pass.id, sectionId: section.id, status: 'reviewed',
          expectedRevision: 0, clientMutationId: crypto.randomUUID(),
        },
      });
      saves.push(performance.now() - before);
      assert.equal(result.reviewUpdate.cycle.pass.decisions[section.id].status, 'reviewed');
      assert.equal(result.workspace, undefined);
    }
    measure('decision p95', saves, 0.95, 200);
  });
  assert.deepEqual(results, [], 'Performance budget exceeded: ' + results.join(', '));
});
