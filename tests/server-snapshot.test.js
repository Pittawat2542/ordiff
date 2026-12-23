import { cycleRoute } from "../server/cycle-api.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tempDirectory, testRepository } from "./fixtures.js";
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

async function scopedDecision() {
  const store = new WorkspaceStore();
  const target = await store.reviews.capture(snapshot("a"), true);
  const decision = {
    sectionId: "section-a",
    passId: target.cycle.pass.id,
    expectedRevision: 0,
    status: "reviewed",
  };
  return { store, target, decision };
}

function forbidHunkReads(store, target) {
  const saved = store.reviews.records.get(target.repo.path).snapshots[target.version];
  Object.defineProperty(saved.sections[0], "lines", {
    get() { assert.fail("This operation should not copy source hunks"); },
  });
}

test("scoped decisions use the stored active pass without traversing source lines", async () => {
  const { store, target, decision } = await scopedDecision();
  forbidHunkReads(store, target);
  // The request target is a routing hint. Its sections are not authoritative.
  await store.cycleAction("decision", decision, { ...target, sections: [] });
  const current = store.reviews.decorate(target);
  assert.equal(current.cycle.pass.decisions["section-a"].status, "reviewed");
});

test("a scoped decision rejects mismatched identities and stale pass targets", async () => {
  const { store, target, decision } = await scopedDecision();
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
  const path = await testRepository(t);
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

async function savedHistory(t) {
  const state = join(await tempDirectory(t), "workspace.json");
  const store = new ReviewStore(state);
  const files = [{ beforeText: "shared", afterText: "evicted" }];
  await store.capture({ ...snapshot("old"), files }, true);
  const active = await store.capture(snapshot("active"), true);
  const folder = (await readdir(store.root)).find((name) => name !== "blobs");
  const metadataFile = join(store.root, folder, "metadata.json");
  const payloadFile = join(store.root, folder, "snapshots", "old.json");
  const [file] = JSON.parse(await readFile(payloadFile, "utf8")).files;
  const blobs = join(store.root, "blobs");
  const blob = join(blobs, file.afterTextHash + ".txt");
  async function reopen() {
    const reopened = new ReviewStore(state);
    await reopened.actionForComparison(active, "general", {
      expectedRevision: 0,
      text: "retained",
    });
    return reopened;
  }
  return { store, state, metadataFile, payloadFile, blobs, blob, reopen };
}

test("reopening resumes interrupted eviction without removing another checkout's source", async (t) => {
  const { store, metadataFile, payloadFile, blobs, blob, reopen } = await savedHistory(t);
  await store.capture(
    {
      ...snapshot("other"),
      repo: { name: "other", path: "/other" },
      files: [{ afterText: "shared" }],
    },
    true,
  );
  await writeFile(join(blobs, "notes.txt"), "unmanaged");

  // Simulate interruption after committing eviction and before unlinking.
  const metadata = JSON.parse(await readFile(metadataFile, "utf8"));
  metadata.snapshots.old.evicted = true;
  await writeFile(metadataFile, JSON.stringify(metadata));
  const reopened = await reopen();
  await assert.rejects(readFile(payloadFile), { code: "ENOENT" });
  await assert.rejects(readFile(blob), { code: "ENOENT" });
  assert.equal(await readFile(join(blobs, "notes.txt"), "utf8"), "unmanaged");
  await reopened.load("/other");
  assert.equal(
    reopened.getSnapshot("/other", "other").files[0].afterText,
    "shared",
  );
});

test("a missing blob alone does not authorize deleting the remaining payload", async (t) => {
  const { state, blob, reopen } = await savedHistory(t);
  await rm(blob);
  await reopen();
  await writeFile(blob, "evicted");
  const restored = new ReviewStore(state);
  await restored.load("/fixture");
  assert.equal(
    restored.getSnapshot("/fixture", "old").files[0].beforeText,
    "shared",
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

test("paging a file reads only the requested source, preserving blank and unterminated lines", async () => {
  const store = new WorkspaceStore();
  const target = await store.reviews.capture({
    ...snapshot("page"),
    files: [{ id: "f", beforeText: "", afterText: "a\n".repeat(255) + "\nlast" }],
  }, true);
  forbidHunkReads(store, target);
  const url = new URL("http://localhost/api/snapshots/page/files/f/text?start=256&limit=2");
  let page;
  await cycleRoute(
    { reviews: store.reviews, checkoutSnapshot: () => target },
    { method: "GET" }, url, {}, (_, value) => { page = value; },
  );
  assert.equal(page.totalLines, 257);
  assert.deepEqual(page.lines, [
    { number: 256, text: "" },
    { number: 257, text: "last", noNewline: true },
  ]);
});
