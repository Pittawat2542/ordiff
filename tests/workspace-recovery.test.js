import assert from "node:assert/strict";
import { apiClient, tempDirectory, git } from "./fixtures.js";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { readRepository } from "../server/git.js";
import { WorkspaceStore } from "../server/workspace.js";

async function fixture(t) {
  const dir = await tempDirectory(t);
  const path = join(dir, "project");
  git(dir, "init", "-q", "--initial-branch=main", path);
  const edit = (text) => writeFile(join(path, "note.txt"), text);
  await edit("original text\n");
  return { path, stateFile: join(dir, "workspace.json"), dir, edit };
}

const defer = (snapshot) => ({
  passId: snapshot.cycle.pass.id,
  sectionId: snapshot.sections[0].id,
  expectedRevision: 0,
  status: "deferred",
  note: "Check this version.",
});

test("a restart after interruption between metadata and index commits restores the activated pass and source together", async (t) => {
  const { stateFile, path, edit } = await fixture(t);
  const store = new WorkspaceStore({ stateFile });
  const initial = await store.connect(path);
  await store.cycleAction("decision", defer(initial));
  await edit("second version\n");
  const next = await store.capture();
  store.persistIndex = async () => {
    throw new Error("interrupted before index rename");
  };
  await assert.rejects(
    store.activateSnapshot(next.version, initial.cycle.pass.id),
    /interrupted/,
  );
  const activated = store.snapshot();
  await store.cycleAction("decision", defer(activated));
  await edit("third version\n");

  const reopened = new WorkspaceStore({ stateFile });
  await reopened.restore();
  const current = reopened.snapshot();
  assert.equal(current.version, next.version);
  assert.equal(current.cycle.pass.snapshotId, current.version);
  assert.equal(current.cycle.pass.id, activated.cycle.pass.id);
  assert.equal(current.files[0].afterText, "second version\n");
  assert.equal(
    current.cycle.pass.decisions[next.sections[0].id].note,
    "Check this version.",
  );
  assert.notEqual(current.cycle.latestSnapshotId, current.version);
  assert.equal(
    JSON.parse(await readFile(stateFile, "utf8")).snapshotId,
    current.version,
  );
  await assert.rejects(reopened.cycleAction("decision", defer(initial)), {
    code: "PASS_CHANGED",
  });
});

test("an agent reading new source never sees decisions belonging to the visible diff", async (t) => {
  const { path, edit } = await fixture(t);
  const store = new WorkspaceStore();
  const initial = await store.connect(path);
  await store.cycleAction("decision", defer(initial));
  await edit("second version\n");
  const context = await store.agentContext({ repositoryPath: path });
  assert.equal(context.visibleSnapshotId, initial.version);
  assert.notEqual(context.snapshot.version, initial.version);
  assert.equal(context.snapshot.cycle.pass, null);
  assert.equal(store.snapshot().cycle.pass.id, initial.cycle.pass.id);
});

test("interruption during a handoff to a new comparison preserves the user's selection", async (t) => {
  const { stateFile, path, edit } = await fixture(t);
  git(path, "add", "note.txt");
  git(path, "commit", "-qm", "base");
  await edit("committed change\n");
  git(path, "commit", "-aqm", "update");
  await edit("working change\n");
  const store = new WorkspaceStore({ stateFile });
  const initial = await store.connect(path);
  const staged = await readRepository(path, {
    kind: "commits",
    beforeRef: "HEAD~1",
    afterRef: "HEAD",
  });
  store.inbox.capture(staged);
  store.reviews.action = async () => {
    throw new Error("interrupted after saving the capture");
  };
  await assert.rejects(
    store.agentPlan({
      snapshotId: staged.version,
      groups: [
        { id: "plan", title: "Commit", sections: [staged.sections[0].id] },
      ],
    }),
    /interrupted/,
  );

  const reopened = new WorkspaceStore({ stateFile });
  await reopened.restore();
  assert.equal(reopened.snapshot().comparisonId, initial.comparisonId);
  assert.equal(reopened.snapshot().cycle.pass.id, initial.cycle.pass.id);
  assert.equal(reopened.snapshot().files[0].afterText, "working change\n");
});

test("workspace readers see the committed source and pass while activation writes are pending", async (t) => {
  const { path, edit } = await fixture(t);
  const store = new WorkspaceStore();
  const initial = await store.connect(path);
  await edit("second version\n");
  const next = await store.capture();
  const persist = store.reviews.persist.bind(store.reviews);
  let commits = 0;
  const pending = Promise.withResolvers();
  const release = Promise.withResolvers();
  store.reviews.persist = async (data) => {
    commits++;
    pending.resolve();
    await release.promise;
    return persist(data);
  };
  const activation = store.activateSnapshot(
    next.version,
    initial.cycle.pass.id,
  );
  await pending.promise;
  const during = store.snapshot();
  release.resolve();
  await activation;
  assert.equal(commits, 1, "activation should commit the source and pass once");
  assert.equal(during.version, initial.version);
  assert.equal(during.cycle.pass.id, initial.cycle.pass.id);
  assert.equal(store.snapshot().version, next.version);
});

test("a failed legacy plan save never exposes the replacement or advances the revision", async (t) => {
  const { path, stateFile } = await fixture(t);
  const store = new WorkspaceStore({ stateFile });
  const { version, sections } = await store.connect(path);
  const submit = (title) => store.submitPlan({
    version,
    groups: [{
      id: "guide", title, description: "",
      steps: [{ sectionId: sections[0].id, explanation: "" }],
    }],
  });
  await submit("Original");
  const revision = store.revision;
  const persist = store.reviews.persist.bind(store.reviews);
  let during;
  store.reviews.persist = async (data) => {
    // The fresh Git capture succeeds before the replacement plan is saved.
    const comparison = data.comparisons[store.snapshot().comparisonId];
    if (comparison.passes.at(-1).planRevision === 1) return persist(data);
    during = store.snapshot();
    throw new Error("metadata write failed");
  };
  await assert.rejects(submit("Replacement"), /metadata write failed/);
  for (const view of [during, store.snapshot()]) {
    assert.equal(view.groups[0].title, "Original");
    assert.equal(view.cycle.pass.planRevision, 1);
  }
  assert.equal(store.revision, revision);
});

test("snapshot readers cannot edit saved plans or previous decisions", async (t) => {
  const { path } = await fixture(t);
  const store = new WorkspaceStore();
  const initial = await store.connect(path);
  const section = initial.sections[0].id;
  await store.cycleAction("decision", defer(initial));
  await store.cycleAction("plan.save", {
    expectedRevision: 0,
    groups: [{ id: "g", title: "Original", sections: [section] }],
  });
  await store.cycleAction("pass.restart");
  const view = store.snapshot();
  view.groups[0].title = "Changed";
  view.cycle.previousDecisions[section].status = "reviewed";
  const saved = store.snapshot();
  assert.equal(saved.groups[0].title, "Original");
  assert.equal(saved.cycle.previousDecisions[section].status, "deferred");
});

function client(t, options) {
  const request = apiClient(t, new WorkspaceStore(options));
  return async (endpoint, input) => {
    const { status, body } = await request(endpoint, input && [JSON.stringify(input)]);
    return { status, ...JSON.parse(body) };
  };
}

test("storage pressure on startup keeps the saved diff, decisions and cleanup API available until retry", async (t) => {
  const { stateFile, path, edit } = await fixture(t);
  const options = { stateFile, reviewLimits: { maxBytes: 4096 } };
  const store = new WorkspaceStore(options);
  const first = await store.connect(path);
  await store.cycleAction("decision", defer(first));
  await edit("x".repeat(5001) + "\n");

  const request = client(t, options);
  const opened = await request("workspace");
  assert.equal(opened.status, 200);
  assert.equal(opened.workspace.version, first.version);
  assert.equal(
    opened.workspace.cycle.pass.decisions[first.sections[0].id].status,
    "deferred",
  );
  assert.match(opened.workspace.cycle.storage.warning, /storage limit/i);
  const scope = {
    repositoryId: first.repositoryId,
    comparisonId: first.comparisonId,
  };
  assert.equal((await request("refresh", scope)).code, "STORAGE_LIMIT");
  const cleared = await request("cycle", { ...scope, action: "storage.clear" });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.workspace.cycle.pass.id, first.cycle.pass.id);
  assert.match(cleared.workspace.cycle.storage.warning, /storage limit/i);

  await edit("fits again\n");
  const retry = await request(
    "comparisons/" + first.comparisonId + "/capture",
    scope,
  );
  assert.equal(retry.status, 200);
  const recovered = await request("workspace");
  assert.equal(recovered.workspace.cycle.storage.warning, undefined);
  assert.equal(recovered.workspace.cycle.pass.id, first.cycle.pass.id);
  assert.equal(
    recovered.workspace.cycle.latestSnapshotId,
    retry.snapshot.version,
  );
  assert.notEqual(retry.snapshot.version, first.version);
});

test("a legacy checkout that cannot fit on first capture leaves the chooser and other repositories usable", async (t) => {
  const { dir, stateFile, path, edit } = await fixture(t);
  await writeFile(stateFile, JSON.stringify({ path }));
  await edit("x".repeat(5001) + "\n");
  const request = client(t, { stateFile, reviewLimits: { maxBytes: 4096 } });
  const opened = await request("workspace");
  assert.equal(opened.status, 200);
  assert.equal(opened.workspace, null);
  assert.match(opened.restoreError, /storage limit/i);
  assert.equal(JSON.parse(await readFile(stateFile, "utf8")).path, path);
  assert.equal(
    JSON.parse(await readFile(stateFile + ".v1.backup", "utf8")).path,
    path,
  );
  const other = join(dir, "other");
  git(dir, "init", "-q", other);
  const selected = await request("repository", { path: other });
  assert.equal(selected.workspace.repo.path, other);
  assert.equal((await request("workspace")).restoreError, undefined);
});

test("a lower storage budget never blocks saving notes or clearing history on already retained source", async (t) => {
  const { stateFile, path, edit } = await fixture(t);
  const store = new WorkspaceStore({ stateFile });
  await store.connect(path);
  await edit("x".repeat(5001) + "\n");
  await store.refresh();
  const active = store.snapshot();
  const reopened = new WorkspaceStore({
    stateFile,
    reviewLimits: { maxBytes: 4096 },
  });
  await reopened.restore();
  await reopened.cycleAction("storage.clear");
  await reopened.cycleAction("decision", defer(active));
  const saved = reopened.snapshot();
  assert.equal(saved.cycle.storage.snapshots, 1);
  assert.equal(
    saved.cycle.pass.decisions[active.sections[0].id].note,
    "Check this version.",
  );
  await edit("still too big".repeat(500));
  await assert.rejects(reopened.refresh(), { code: "STORAGE_LIMIT" });
  assert.equal(reopened.snapshot().version, active.version);
  assert.match(reopened.snapshot().cycle.storage.warning, /storage limit/i);
});

// Captured from v0.4.0 (cf21fc4), including the separate blob and snapshot.
// Rebind only the checkout path and its dependent 0.4.0 hashes. CI does not
// need tag history, network access or a second server installation.
async function installLegacy({ dir, path, stateFile }) {
  const json = await readFile(
    new URL("./fixtures/v0.4.0-review.json", import.meta.url),
    "utf8",
  );
  const hash = (value) =>
    createHash("sha256")
      .update(JSON.stringify(value))
      .digest("hex")
      .slice(0, 24);
  const old = JSON.parse(json).snapshot;
  const version = hash([
    path,
    old.comparison,
    "",
    null,
    [[old.sections[0].id, null]],
    [["note.txt", null, old.files[0].after]],
  ]);
  const { workspace, metadata, snapshot, blobs } = JSON.parse(
    json
      .replaceAll("/legacy/project", () => path)
      .replaceAll(old.version, version),
  );
  const reviews = join(dir, "reviews");
  const directory = join(reviews, hash(path));
  await mkdir(join(directory, "snapshots"), { recursive: true });
  await mkdir(join(reviews, "blobs"));
  await writeFile(stateFile, JSON.stringify(workspace));
  await writeFile(join(directory, "metadata.json"), JSON.stringify(metadata));
  await writeFile(
    join(directory, "snapshots", version + ".json"),
    JSON.stringify(snapshot),
  );
  for (const [name, text] of Object.entries(blobs))
    await writeFile(join(reviews, "blobs", name), text);
  return metadata.comparisons[snapshot.comparisonId];
}

test("a 0.4.0 data root preserves the original pass, deferred note, comments and published batch through a write and restart", async (t) => {
  const files = await fixture(t);
  const legacy = await installLegacy(files);
  const store = new WorkspaceStore({ stateFile: files.stateFile });
  await store.restore();
  const first = store.snapshot();
  assert.equal(first.cycle.pass.id, legacy.activePassId);
  assert.equal(first.cycle.latestSnapshotId, first.version);
  assert.equal(first.cycle.pass.snapshotId, first.version);
  assert.equal(first.files[0].afterText, "original text\n");
  assert.equal(
    first.cycle.pass.decisions[first.sections[0].id].note,
    "Check the original note.",
  );
  assert.deepEqual(first.cycle.feedback, legacy.feedback);
  await store.cycleAction("general", {
    expectedRevision: 1,
    text: "New draft",
  });
  const reopened = new WorkspaceStore({ stateFile: files.stateFile });
  await reopened.restore();
  const current = reopened.snapshot();
  assert.equal(current.cycle.pass.id, legacy.activePassId);
  assert.equal(current.cycle.pass.snapshotId, current.version);
  assert.equal(
    current.cycle.pass.decisions[first.sections[0].id].status,
    "deferred",
  );
  assert.equal(current.cycle.feedback.general, "New draft");
  assert.deepEqual(current.cycle.feedback.comments, legacy.feedback.comments);
  const published = await reopened.cycleAction("batch.get", {
    id: legacy.batches[0].id,
  });
  assert.deepEqual(published, legacy.batches[0]);
});

test("a future storage schema cannot be rewritten by an older backend", async (t) => {
  const { path, stateFile } = await fixture(t);
  const store = new WorkspaceStore({ stateFile });
  await store.connect(path);
  const saved = await readFile(stateFile, "utf8");
  const future = JSON.stringify({ ...JSON.parse(saved), schemaVersion: 42 });
  await writeFile(stateFile, future);
  await assert.rejects(new WorkspaceStore({ stateFile }).restore(), {
    code: "UNSUPPORTED_SCHEMA",
  });
  assert.equal(await readFile(stateFile, "utf8"), future);
});
