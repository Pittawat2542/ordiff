import test from 'node:test';
import { preview } from './publication.js';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm, realpath, rename, symlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createApi } from '../server/api.js';
import { WorkspaceStore } from '../server/workspace.js';

async function setup(t) {
  const path = await mkdtemp(join(tmpdir(), 'ordiff-api-'));
  execFileSync('git', ['-C', path, 'init', '-q']);
  await writeFile(join(path, 'run.ts'), 'export const status = "failed";\n');
  const store = new WorkspaceStore();
  const server = createServer(createApi({ store, defaultPath: path }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(path, { recursive: true, force: true }); });
  const post = (endpoint, body = {}, headers = {}) => fetch(url + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { path, store, url, post };
}

test('the app starts with no repository, connects a real Git diff, and disconnects back to onboarding', async t => {
  const { path, url, post } = await setup(t);
  assert.equal((await (await fetch(url + '/api/workspace')).json()).workspace, null);
  assert.equal((await post('/api/repository', { path })).status, 200);
  const connected = await (await fetch(url + '/api/workspace')).json();
  assert.equal(connected.workspace.repo.source, 'git');
  assert.equal(connected.workspace.sections.length, 1);
  assert.equal(connected.workspace.groups.length, 0);
  assert.equal((await (await fetch(url + '/api/workspace?since=' + connected.revision)).json()).unchanged, true);
  await post('/api/disconnect');
  assert.equal((await (await fetch(url + '/api/workspace')).json()).workspace, null);
});

test('cross-origin requests cannot select a directory or read a connected repository', async t => {
  const { path, url, store, post } = await setup(t);
  const denied = await post('/api/repository', { path }, { Origin: 'https://unrelated.example' });
  assert.equal(denied.status, 403);
  assert.equal(store.snapshot(), null);
  assert.equal((await fetch(url + '/api/workspace', { headers: { Origin: 'https://unrelated.example' } })).status, 403);
});

test('directory browsing lists sorted folders and directory symlinks without files or workspace changes', async t => {
  const { path, url, store } = await setup(t);
  await mkdir(join(path, 'zebra'));
  await mkdir(join(path, 'alpha'));
  await mkdir(join(path, '.hidden'));
  await symlink(join(path, 'alpha'), join(path, 'linked'));
  await symlink(join(path, 'missing'), join(path, 'broken'));
  const response = await fetch(`${url}/api/directories?path=${encodeURIComponent(path)}`);
  assert.equal(response.status, 200);
  const listing = await response.json();
  assert.equal(listing.path, await realpath(path));
  assert.equal(listing.homePath, homedir());
  assert.deepEqual(listing.directories.map(dir => dir.name), ['alpha', 'linked', 'zebra']);
  assert.ok(listing.breadcrumbs.some(crumb => crumb.path === listing.parentPath));
  const hidden = await (await fetch(`${url}/api/directories?path=${encodeURIComponent(path)}&showHidden=true`)).json();
  assert.ok(hidden.directories.some(dir => dir.name === '.hidden'));
  assert.equal((await fetch(`${url}/api/directories?path=${encodeURIComponent(join(path, 'run.ts'))}`)).status, 400);
  assert.equal((await fetch(`${url}/api/directories?path=${encodeURIComponent(join(path, 'missing'))}`)).status, 400);
  assert.equal((await fetch(`${url}/api/directories?path=~`)).status, 200);
  assert.equal(store.snapshot(), null);
  assert.equal(store.revision, 0);
  assert.equal((await fetch(`${url}/api/directories`, { headers: { Origin: 'https://unrelated.example' } })).status, 403);
  assert.equal((await fetch(`${url}/api/directories`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
});

test('workspace responses publish recent history and removing entries changes only metadata', async t => {
  const { path, url, post } = await setup(t);
  const opened = await (await post('/api/repository', { path })).json();
  assert.deepEqual(opened.recentRepositories.map(repo => repo.path), [opened.workspace.repo.path]);
  const workspace = await (await fetch(url + '/api/workspace')).json();
  assert.deepEqual(workspace.recentRepositories, opened.recentRepositories);
  assert.equal((await post('/api/recent-repositories/remove', { path }, { Origin: 'https://unrelated.example' })).status, 403);
  const removed = await (await post('/api/recent-repositories/remove', { path: opened.workspace.repo.path })).json();
  assert.deepEqual(removed.recentRepositories, []);
  assert.equal(removed.workspace.repo.path, opened.workspace.repo.path);
  assert.equal(removed.revision, opened.revision + 1);
  assert.equal((await post('/api/recent-repositories/remove', {})).status, 400);
});

test('two clients cannot publish a different draft via cycle or feedback-batches', async t => {
  const { path, post } = await setup(t);
  const { workspace } = await (await post('/api/repository', { path })).json();
  const scope = { repositoryId: workspace.repositoryId, comparisonId: workspace.comparisonId };
  const cycle = (action, input) => post('/api/cycle', { ...scope, action, input });
  const created = await (await cycle('comment.create', {
    path: 'run.ts', intent: 'change', text: 'Review this.',
  })).json();
  const id = created.result.id;
  const approved = await preview(created.workspace, [id], true);
  const edited = await (await cycle('comment.update', {
    id, expectedRevision: 1, patch: { text: 'Newer feedback.' },
  })).json();
  for (const response of [
    await cycle('batch.publish', approved),
    await post('/api/feedback-batches', { ...scope, ...approved }),
  ]) {
    assert.equal(response.status, 409);
    const error = await response.json();
    assert.equal(error.code, 'PREVIEW_CHANGED');
    assert.match(error.message, /refresh/i);
  }
  assert.deepEqual((await (await cycle('batch.list', {})).json()).result, []);
  const latest = await preview(edited.workspace, [id], true);
  const published = await (await cycle('batch.publish', latest)).json();
  assert.equal(published.result.comments[0].text, 'Newer feedback.');
  assert.match(published.result.markdown, /Newer feedback\./);
});

test('workspace events report revisions without rescanning Git and reject cross-site readers', async t => {
  const { path, url, post } = await setup(t);
  const abort = new AbortController();
  t.after(() => abort.abort());
  const response = await fetch(url + '/api/events', { signal: abort.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  assert.match(await read(), /data: \{"revision":0,/);
  await post('/api/repository', { path });
  assert.match(await read(), /data: \{"revision":1,/);
  // A notification subscription must not make subsequent filesystem edits visible.
  await writeFile(join(path, 'extra.ts'), 'export const extra = true;\n');
  const snapshot = await (await fetch(url + '/api/workspace')).json();
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.workspace.sections.length, 1);
  await post('/api/refresh');
  assert.match(await read(), /data: \{"revision":2,/);
  assert.equal((await fetch(url + '/api/events', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
});

test('subscribed clients hear about external edits without advancing the visible pass', async t => {
  const { path, url, post } = await setup(t);
  const { workspace: opened } = await (await post('/api/repository', { path })).json();
  const response = await fetch(url + '/api/events', { signal: AbortSignal.timeout(10000) });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  t.after(() => reader.cancel().catch(() => {}));
  await reader.read(); // Initial workspace revision.
  await writeFile(join(path, 'run.ts'), 'export const status = "updated";\n');
  const event = await reader.read();
  assert.match(event.value, /source-change-available/);
  const { workspace } = await (await fetch(url + '/api/workspace')).json();
  assert.equal(workspace.cycle.pass.id, opened.cycle.pass.id);
  assert.equal(workspace.version, opened.version);
  assert.notEqual(workspace.cycle.latestSnapshotId, opened.version);
});

test('subscribers get one warning per scan outage and can still refresh manually', async t => {
  const { path, url, post, store } = await setup(t);
  const { workspace, revision } = await (await post('/api/repository', { path })).json();
  const { repositoryId, comparisonId } = workspace;
  // Drive the real async detector through its retry delay without sleeping.
  let scan;
  const schedule = t.mock.method(globalThis, 'setInterval', (callback) => {
    scan = callback;
    return {};
  });
  const stream = await fetch(url + '/api/events', { signal: AbortSignal.timeout(10000) });
  schedule.mock.restore();
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  t.after(() => reader.cancel().catch(() => {}));
  await reader.read(); // Initial workspace revision.
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const tick = async () => {
    now += 35000;
    await scan();
  };
  const git = join(path, '.git'), offline = join(path, '.git-offline');
  await rename(git, offline);
  await tick();
  await tick();
  assert.equal(store.revision, revision);
  await rename(offline, git);
  await writeFile(join(path, 'run.ts'), 'export const status = "recovered";\n');
  await tick();
  assert.equal(store.revision, revision + 1);
  await rename(git, offline);
  await tick();
  await rename(offline, git);
  const refreshed = await (await post('/api/refresh', { repositoryId, comparisonId })).json();
  assert.notEqual(refreshed.workspace.version, workspace.version);
  assert.equal(refreshed.revision, revision + 2);
  let messages = '';
  while (!messages.includes('workspace-updated') || !messages.endsWith('\n\n')) {
    const { done, value } = await reader.read();
    assert.equal(done, false, 'The event stream closed before manual refresh');
    messages += value;
  }
  const events = messages.trim().split('\n\n').map((line) => JSON.parse(line.slice('data: '.length)));
  const warning = { type: 'scan-failed', repositoryId, comparisonId };
  assert.deepEqual(events.filter((event) => event.type === 'scan-failed'), [warning, warning]);
  assert.deepEqual(events.map((event) => event.type), [
    'scan-failed', 'source-change-available', 'scan-failed', 'workspace-updated',
  ]);
});

test('a real MCP stdio client can discover tools, read Git hunks, and send a plan to the same app', async t => {
  const { path, store, url, post } = await setup(t);
  await symlink('run.ts', join(path, 'status-link'));
  await post('/api/repository', { path });
  const child = spawn(process.execPath, ['server/mcp.js'], { cwd: process.cwd(), env: { ...process.env, ORDIFF_URL: url }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { child.stdin.end(); child.kill(); });
  let sequence = 0;
  const pending = new Map();
  const reader = createInterface({ input: child.stdout });
  reader.on('line', line => {
    const message = JSON.parse(line);
    const entry = pending.get(message.id);
    if (entry) { clearTimeout(entry.timeout); pending.delete(message.id); message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result); }
  });
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`MCP request timed out: ${method}`)); }, 8000);
    pending.set(id, { resolve, reject, timeout });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'ordiff-test', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const tools = await rpc('tools/list');
  assert.deepEqual(tools.tools.map(tool => tool.name).sort(), ['get_feedback_batch', 'get_review_context', 'list_feedback_batches', 'report_feedback_outcomes', 'submit_review_plan']);
  const metadata = JSON.parse((await rpc('tools/call', { name: 'get_review_context', arguments: {} })).content[0].text);
  assert.equal(metadata.repo, store.snapshot().repo.path);
  assert.equal(metadata.groups, undefined);
  assert.equal(metadata.planStatus, undefined);
  assert.equal(metadata.sections[0].lines, undefined);
  assert.equal(metadata.sections[0].role, undefined);
  const contextResult = await rpc('tools/call', { name: 'get_review_context', arguments: { includeDiff: true } });
  assert.equal(contextResult.isError, undefined);
  const context = JSON.parse(contextResult.content[0].text);
  assert.ok(context.sections[0].lines.some(line => line.text.includes('failed')));
  const link = context.sections.find(section => section.path === 'status-link');
  assert.deepEqual(link.modes, { before: null, after: '120000' });
  assert.equal(link.lines[0].text, 'run.ts');
  assert.equal(link.lines[0].noNewline, true);
  const submitted = await rpc('tools/call', { name: 'submit_review_plan', arguments: { version: context.version, groups: [{ title: 'Expose failure', sections: [context.sections[0].id] }] } });
  assert.equal(submitted.isError, undefined);
  assert.equal(store.snapshot().groups[0].title, 'Expose failure');
  assert.equal(store.snapshot().groups[0].sections[0], context.sections[0].id);
  assert.equal(store.snapshot().groups[0].description, '');
  const detailed = await rpc('tools/call', { name: 'submit_review_plan', arguments: {
    version: context.version,
    groups: [{ title: 'Expose failure', description: 'Follow the contract.', sections: [context.sections[0].id], explanations: { [context.sections[0].id]: 'Start here.' } }],
  } });
  assert.equal(detailed.isError, undefined);
  const proposal=JSON.parse(detailed.content[0].text);
  assert.equal(proposal.status,'pending-human-acceptance');
  assert.equal(store.snapshot().groups[0].explanations[context.sections[0].id], undefined);
  const comment=await store.cycleAction('comment.create',{path:'run.ts',text:'Handle cancellation.',intent:'change',clientMutationId:'mcp-comment'});
  const batch=await store.cycleAction('batch.publish',{...await preview(store.snapshot(),[comment.id]),clientMutationId:'mcp-publish'});
  const published=JSON.parse((await rpc('tools/call',{name:'get_feedback_batch',arguments:{batchId:batch.id}})).content[0].text);
  assert.equal(published.comments[0].text,'Handle cancellation.');
  await rpc('tools/call',{name:'report_feedback_outcomes',arguments:{batchId:batch.id,snapshotId:context.version,clientMutationId:'mcp-report',outcomes:[{commentId:comment.id,outcome:'addressed',explanation:'Handled cancellation.'}]}});
  assert.equal(store.snapshot().cycle.feedback.comments[0].status,'addressed');
  await writeFile(join(path,'run.ts'),'export const status = "updated";\n');
  const fresh=JSON.parse((await rpc('tools/call',{name:'get_review_context',arguments:{}})).content[0].text);
  assert.notEqual(fresh.version,context.version);assert.equal(store.snapshot().version,context.version);
  const withPlan = JSON.parse((await rpc('tools/call', { name: 'get_review_context', arguments: { includePlan: true, snapshotId:context.version } })).content[0].text);
  assert.equal(withPlan.groups[0].title, 'Expose failure');
  for (const sections of [['missing'], [context.sections[0].id, context.sections[0].id]]) {
    const rejected = await rpc('tools/call', { name: 'submit_review_plan', arguments: { version: context.version, groups: [{ title: 'Invalid', sections }] } });
    assert.equal(rejected.isError, true);
  }
  const stale = await rpc('tools/call', { name: 'submit_review_plan', arguments: { version: 'stale', groups: [{ title: 'Invalid', sections: [context.sections[0].id] }] } });
  assert.equal(stale.isError, true);
});

test("a background capture, plan and retry stay tied to their original checkout", async (t) => {
  const { path, url, post } = await setup(t);
  const other = await realpath(await mkdtemp(join(tmpdir(), "ordiff-second-")));
  t.after(() => rm(other, { recursive: true, force: true }));
  execFileSync("git", ["-C", other, "init", "-q"]);
  await writeFile(join(other, "web.ts"), "export const web = true;\n");
  const first = (await (await post("/api/repository", { path })).json())
    .workspace;
  const context = await (
    await post("/api/context", { repositoryPath: other })
  ).json();
  assert.equal(context.workspace.repo.path, other);
  const input = {
    repositoryPath: other,
    snapshotId: context.workspace.version,
    groups: [
      {
        id: "web",
        title: "Web",
        sections: [context.workspace.sections[0].id],
        explanations: {},
      },
    ],
  };
  const submit = async () => (await post("/api/agent/plan", input)).json();
  const plan = await submit();
  assert.ok(plan.result?.id);
  const state = async () => (await fetch(url + "/api/workspace")).json();
  assert.equal((await state()).workspace.version, first.version);
  assert.deepEqual(
    (await state()).repositories.filter((r) => r.unseen).map((r) => r.path),
    [other],
  );
  assert.match(
    (await (await post("/api/context")).json()).error,
    /repositoryPath/,
  );
  await writeFile(join(other, "web.ts"), "changed after capture\n");
  const opened = (await (await post("/api/repository", { path: other })).json())
    .workspace;
  assert.equal(opened.version, context.workspace.version);
  assert.equal(opened.groups[0].title, "Web");
  assert.equal((await submit()).result.id, plan.result.id);
  assert.ok(!(await state()).repositories.some((r) => r.unseen));
});

test("a delayed review edit and preview use the checkout they were opened from", async (t) => {
  const { path, url, post } = await setup(t);
  const first = (await (await post("/api/repository", { path })).json())
    .workspace;
  await post("/api/disconnect");
  const edit = await post("/api/cycle", {
    repositoryId: first.repositoryId,
    comparisonId: first.comparisonId,
    action: "general",
    input: { text: "Remember this checkout", expectedRevision: 0 },
  });
  assert.equal(edit.status, 200);
  assert.equal(
    (await edit.json()).workspace.cycle.feedback.general,
    "Remember this checkout",
  );
  const scope = new URLSearchParams({
    repositoryId: first.repositoryId,
    comparisonId: first.comparisonId,
  });
  assert.equal(
    (await fetch(url + "/api/snapshots/" + first.version + "?" + scope)).status,
    200,
  );
  assert.equal(
    (await (await fetch(url + "/api/workspace")).json()).workspace,
    null,
  );
});

test('cycle events identify the acknowledged write without echoing its contents', async t => {
  const { path, url, post } = await setup(t);
  const { workspace } = await (await post('/api/repository', { path })).json();
  const stream = await fetch(url + '/api/events', { signal: AbortSignal.timeout(10000) });
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  t.after(() => reader.cancel().catch(() => {}));
  await reader.read();
  const response = await post('/api/cycle', {
    repositoryId: workspace.repositoryId,
    comparisonId: workspace.comparisonId,
    action: 'general',
    input: { clientMutationId: 'local-save', text: 'private text', expectedRevision: 0 },
  });
  const { revision } = await response.json();
  const event = JSON.parse((await reader.read()).value.slice('data: '.length));
  assert.equal(event.revision, revision);
  assert.equal(event.clientMutationId, 'local-save');
  assert.ok(!JSON.stringify(event).includes('private text'));
});

test('cycle saves omit diff contents only when the client has that snapshot', async t => {
  const { path, post } = await setup(t);
  const { workspace } = await (await post('/api/repository', { path })).json();
  const save = async (knownSnapshotId, expectedRevision) => (await post('/api/cycle', {
    repositoryId: workspace.repositoryId,
    comparisonId: workspace.comparisonId,
    knownSnapshotId,
    action: 'decision',
    input: { passId: workspace.cycle.pass.id, sectionId: workspace.sections[0].id, status: 'reviewed', expectedRevision },
  })).json();
  const ack = await save(workspace.version, 0);
  assert.equal(ack.reviewUpdate?.version, workspace.version);
  assert.equal(ack.reviewUpdate.cycle.pass.decisions[workspace.sections[0].id].status, 'reviewed');
  assert.equal(ack.reviewUpdate.sections, undefined);
  assert.equal(ack.reviewUpdate.files, undefined);
  assert.equal(ack.workspace, undefined);
  const fallback = await save('unknown', 1);
  assert.deepEqual(fallback.workspace.sections, workspace.sections);
});
