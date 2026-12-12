import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewStore } from "../server/review-store.js";
import { WorkspaceStore } from "../server/workspace.js";

function snapshot(version) {
  return {
    version,
    capturedAt: "2026-01-01T00:00:00Z",
    repo: { name: "fixture", path: "/fixture" },
    files: [],
    sections: [
      {
        id: "section-" + version,
        path: "code.txt",
        lines: [{ type: "add", new: 1, old: null, text: version }],
      },
    ],
  };
}

test("scoped decisions use the stored active pass without traversing source lines", async () => {
  const store = new WorkspaceStore();
  const target = await store.reviews.capture(snapshot("a"), true);
  const saved = store.reviews.records.get(target.repo.path).snapshots.a;
  let reads = 0;
  const lines = saved.sections[0].lines;
  Object.defineProperty(saved.sections[0], "lines", {
    enumerable: true,
    get() {
      reads++;
      return lines;
    },
  });
  const decision = {
    sectionId: "section-a",
    passId: target.cycle.pass.id,
    expectedRevision: 0,
    status: "reviewed",
  };
  // The request target is a routing hint. Its sections are not authoritative.
  await store.cycleAction("decision", decision, { ...target, sections: [] });
  const current = store.reviews.decorate(target);
  assert.equal(current.cycle.pass.decisions["section-a"].status, "reviewed");
  assert.equal(reads, 0, "a metadata-only save should not copy the diff");
});

test("a scoped decision rejects mismatched identities and stale pass targets", async () => {
  const store = new WorkspaceStore();
  const target = await store.reviews.capture(snapshot("a"), true);
  const decision = {
    sectionId: "section-a",
    passId: target.cycle.pass.id,
    expectedRevision: 0,
    status: "reviewed",
  };
  await assert.rejects(
    store.cycleAction("decision", decision, {
      ...target,
      repositoryId: "unknown",
    }),
    { code: "REPOSITORY_CHANGED" },
  );
  const next = await store.reviews.capture(snapshot("b"), true);
  await assert.rejects(store.cycleAction("decision", decision, target), {
    code: "PASS_CHANGED",
  });
  assert.deepEqual(store.reviews.decorate(next).cycle.pass.decisions, {});
});

test("a reset from a stale tab cannot evict the comparison selected in another tab", async (t) => {
  const path = await realpath(await mkdtemp(join(tmpdir(), "ordiff-tabs-")));
  t.after(() => rm(path, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", path]);
  const repo = { name: "fixture", path };
  const store = new WorkspaceStore();
  const previous = await store.reviews.capture(
    { ...snapshot("a"), repo },
    true,
  );
  const current = await store.reviews.capture(
    {
      ...snapshot("b"),
      repo,
      comparison: { kind: "commits", beforeRef: "HEAD", afterRef: "HEAD" },
    },
    true,
  );
  await store.connect(path, { comparisonId: current.comparisonId });
  await assert.rejects(
    store.cycleAction(
      "storage.reset",
      { confirmRepository: repo.name, resetId: null },
      previous,
    ),
    { code: "WORKSPACE_CHANGED" },
  );
  assert.equal(store.snapshot().cycle.pass.id, current.cycle.pass.id);
  assert.equal(store.reviews.getSnapshot(path, "b").version, "b");
});

test("reopening resumes interrupted eviction without removing another checkout's source", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ordiff-eviction-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = join(dir, "workspace.json");
  const store = new ReviewStore(state);
  await store.capture(
    {
      ...snapshot("old"),
      files: [{ beforeText: "shared", afterText: "evicted" }],
    },
    true,
  );
  const active = await store.capture(snapshot("active"), true);
  const folder = (await readdir(store.root)).find((name) => name !== "blobs");
  const metadataFile = join(store.root, folder, "metadata.json");
  const payloadFile = join(store.root, folder, "snapshots", "old.json");
  const [file] = JSON.parse(await readFile(payloadFile, "utf8")).files;
  await store.capture(
    {
      ...snapshot("other"),
      repo: { name: "other", path: "/other" },
      files: [{ afterText: "shared" }],
    },
    true,
  );
  const blobs = join(store.root, "blobs");
  await writeFile(join(blobs, "notes.txt"), "unmanaged");

  // Simulate interruption after committing eviction and before unlinking.
  const metadata = JSON.parse(await readFile(metadataFile, "utf8"));
  metadata.snapshots.old.evicted = true;
  await writeFile(metadataFile, JSON.stringify(metadata));
  const reopened = new ReviewStore(state);
  await reopened.actionForComparison(active, "general", {
    expectedRevision: 0,
    text: "retained",
  });

  await assert.rejects(readFile(payloadFile), { code: "ENOENT" });
  await assert.rejects(readFile(join(blobs, file.afterTextHash + ".txt")), {
    code: "ENOENT",
  });
  assert.equal(await readFile(join(blobs, "notes.txt"), "utf8"), "unmanaged");
  await reopened.load("/other");
  assert.equal(
    reopened.getSnapshot("/other", "other").files[0].afterText,
    "shared",
  );
});

test("a missing blob alone does not authorize deleting the remaining payload", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ordiff-recovery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = join(dir, "workspace.json");
  const store = new ReviewStore(state);
  await store.capture(
    {
      ...snapshot("old"),
      files: [{ beforeText: "saved", afterText: "missing" }],
    },
    true,
  );
  const active = await store.capture(snapshot("active"), true);
  const folder = (await readdir(store.root)).find((name) => name !== "blobs");
  const payload = join(store.root, folder, "snapshots", "old.json");
  const [file] = JSON.parse(await readFile(payload, "utf8")).files;
  const blob = join(store.root, "blobs", file.afterTextHash + ".txt");
  await rm(blob);
  const reopened = new ReviewStore(state);
  await reopened.actionForComparison(active, "general", {
    expectedRevision: 0,
    text: "saved",
  });
  await writeFile(blob, "missing");
  const restored = new ReviewStore(state);
  await restored.load("/fixture");
  assert.equal(
    restored.getSnapshot("/fixture", "old").files[0].beforeText,
    "saved",
  );
});

test("clearing history honors unsubmitted capture leases until they expire", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const store = new ReviewStore(null, { leaseMs: 1000 });
  const active = await store.capture(snapshot("active"), true);
  await store.capture(snapshot("unsubmitted"));
  await store.capture(snapshot("newest"));
  await store.action(active, "storage.clear");
  assert.equal(
    store.getSnapshot("/fixture", "unsubmitted").version,
    "unsubmitted",
  );
  now += 1001;
  await store.action(active, "storage.clear");
  assert.throws(() => store.getSnapshot("/fixture", "unsubmitted"), {
    code: "HISTORY_EVICTED",
  });
  assert.equal(store.getSnapshot("/fixture", "newest").version, "newest");
});
