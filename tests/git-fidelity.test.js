import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git, testRepository } from "./fixtures.js";
import { readRepository, sourceSignature } from "../server/git.js";
import { matchSections, ReviewStore } from "../server/review-store.js";
import { WorkspaceStore } from "../server/workspace.js";
import { cycleRoute } from "../server/cycle-api.js";

async function fixture(t, original = "a\n") {
  const root = await testRepository(t);
  git(root, "config", "core.filemode", "true");
  const path = join(root, "code.md");
  await writeFile(path, original);
  await writeFile(join(root, "target.sh"), "do not read through a link\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  return { root, path };
}

async function readWithGitEnv(root, key, value) {
  const previous = process.env[key];
  process.env[key] = value;
  try {
    return await readRepository(root);
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
}

function assertModified(previous, current) {
  assert.notEqual(current.version, previous.version);
  const section = current.sections[0];
  assert.notEqual(section.id, previous.sections[0].id);
  assert.deepEqual(matchSections(previous, current).matches[section.id], {
    kind: "modified",
    previousId: previous.sections[0].id,
  });
}

test("a multi-file capture reads Git in batches and preserves literal paths and blob boundaries", async (t) => {
  const root = await testRepository(t);
  const paths = Array.from({ length: 24 }, (_, i) => `[x]\tname\n${i}.ts`);
  for (const path of paths) await writeFile(join(root, path), `old ${path}`);
  git(root, "add", ".");
  git(root, "commit", "-qm", "many files");
  const prefix = "new\rdiff --git nested\u2028diff --git another ";
  for (const path of paths) await writeFile(join(root, path), `${prefix}${path}\n`);
  const trace = join(root, ".git", "capture.trace");
  const snapshot = await readWithGitEnv(root, "GIT_TRACE", trace);
  assert.deepEqual(snapshot.files.map((file) => file.path), paths.sort());
  for (const [i, file] of snapshot.files.entries()) {
    assert.equal(file.beforeText, `old ${file.path}`);
    assert.equal(file.afterText, `${prefix}${file.path}\n`);
    assert.equal(snapshot.sections[i].fileId, file.id);
    assert.equal(snapshot.sections[i].lines.at(-1).text, file.path.split("\n")[1]);
  }
  const calls = (await readFile(trace, "utf8")).match(/built-in: git /g);
  assert.ok(calls.length < paths.length, `${calls.length} Git invocations for ${paths.length} files`);
});

test("new text files respect Git's global binary diff attributes", async (t) => {
  const { root } = await fixture(t);
  const config = join(root, ".git", "test.config");
  const attributes = join(root, ".git", "attributes");
  await writeFile(attributes, "*.opaque -diff\n");
  await writeFile(config, `[core]\nattributesFile = "${attributes}"\n`);
  await writeFile(join(root, "new.opaque"), "looks like plain text\n");
  const { sections } = await readWithGitEnv(root, "GIT_CONFIG_GLOBAL", config);
  assert.equal(sections[0].symbol, "Binary file changed");
});

test("replacing a tracked directory with a file captures its deleted children", async (t) => {
  const root = await testRepository(t);
  const dir = join(root, "item");
  await mkdir(dir);
  await writeFile(join(dir, "old"), "old\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "directory");
  await rm(dir, { recursive: true });
  await writeFile(dir, "new\n");
  const { sections } = await readRepository(root);
  assert.deepEqual(
    sections.map(({ path, lines }) => [path, lines[0].type, lines[0].text]),
    [["item", "add", "new"], ["item/old", "remove", "old"]],
  );
});

test("chmod on an existing edit invalidates its hunk and reviewed pass", async (t) => {
  const { root, path } = await fixture(t);
  await writeFile(path, "b\n");
  const store = new WorkspaceStore();
  const first = await store.connect(root);
  await store.cycleAction("decision", {
    passId: first.cycle.pass.id,
    sectionId: first.sections[0].id,
    status: "reviewed",
    expectedRevision: 0,
  });
  const signature = await sourceSignature(first);
  await chmod(path, 0o755);
  assert.notEqual(await sourceSignature(first), signature);
  const next = await store.refresh();
  assertModified(first, next);
  assert.notEqual(next.cycle.pass.id, first.cycle.pass.id);
  assert.deepEqual(next.cycle.pass.decisions, {});
  assert.deepEqual(next.sections[0].modes, {
    before: "100644",
    after: "100755",
  });
  assert.deepEqual(
    next.sections[0].lines.map((l) => l.text),
    ["a", "b"],
  );
  assert.equal(next.files[0].after.mode, "100755");
  await chmod(path, 0o644);
  assert.equal((await readRepository(root)).version, first.version);
});

test("the index controls executable mode when Git ignores filesystem permissions", async (t) => {
  const { root, path } = await fixture(t);
  git(root, "config", "core.filemode", "false");
  await writeFile(path, "b\n");
  git(root, "add", "code.md");
  const before = await readRepository(root);
  const signature = await sourceSignature(before);
  git(root, "add", "--chmod=+x", "code.md");
  assert.notEqual(await sourceSignature(before), signature);
  const after = await readRepository(root);
  assertModified(before, after);
  assert.equal(after.files[0].after.mode, "100755");
});

test("a mode-only edit exposes both Git metadata rows without inventing source numbers", async (t) => {
  const { root, path } = await fixture(t);
  await chmod(path, 0o755);
  const [section] = (await readRepository(root)).sections;
  assert.deepEqual(section.modes, { before: "100644", after: "100755" });
  assert.deepEqual(
    section.lines.map((l) => [l.old, l.new, l.text]),
    [
      [null, null, "old mode 100644"],
      [null, null, "new mode 100755"],
    ],
  );
});

test("even identical bytes show the new link target in the same hunk as the old file", async (t) => {
  const { root, path } = await fixture(t, "target.sh");
  await rm(path);
  await symlink("target.sh", path);
  const { sections } = await readRepository(root);
  assert.equal(sections.length, 1);
  assert.deepEqual(sections[0].modes, { before: "100644", after: "120000" });
  assert.equal(sections[0].lines.find((l) => l.new === 1).text, "target.sh");
  assert.equal(sections[0].lines.find((l) => l.old === 1).text, "target.sh");
});

test("a binary replacing a link stays modified when only its bytes change", async (t) => {
  const { root, path } = await fixture(t);
  await rm(path);
  await symlink("target.sh", path);
  git(root, "add", ".");
  git(root, "commit", "-qm", "link");
  await rm(path);
  await writeFile(path, Buffer.from([0, 1]));
  const original = await readRepository(root);
  await writeFile(path, Buffer.from([0, 2]));
  const changed = await readRepository(root);
  assertModified(original, changed);
  assert.equal(changed.sections[0].lines[0].text, "target.sh");
});

test("switching a regular file to a symbolic link compares its literal target in working and committed snapshots", async (t) => {
  const { root, path } = await fixture(t);
  // Git's numstat calls the entire type change binary even though the link is text.
  await writeFile(join(root, ".git/info/attributes"), "code.md -diff\n");
  await rm(path);
  await symlink("target.sh", path);
  const working = await readRepository(root);
  git(root, "add", ".");
  git(root, "commit", "-qm", "link");
  await rm(path);
  await writeFile(path, "other working contents\n");
  const committed = await readRepository(root, {
    kind: "commits",
    beforeRef: "HEAD~1",
    afterRef: "HEAD",
  });
  for (const snapshot of [working, committed]) {
    const [file] = snapshot.files;
    assert.equal(file.afterText, "target.sh");
    assert.equal(file.after.mode, "120000");
    assert.equal(snapshot.sections.length, 1);
    const [hunk] = snapshot.sections;
    assert.deepEqual(hunk.modes, { before: "100644", after: "120000" });
    assert.deepEqual(
      hunk.lines.map((l) => [l.old, l.new, l.text]),
      [
        [1, null, "a"],
        [null, 1, "target.sh"],
      ],
    );
    assert.equal(
      hunk.file,
      undefined,
      "no Markdown rendering of a link target",
    );
    assert.doesNotMatch(JSON.stringify(snapshot), /do not read through/);
  }
  const reversed = await readRepository(root);
  assert.equal(reversed.files[0].beforeText, "target.sh");
  assert.deepEqual(
    reversed.sections[0].lines.map((line) => line.text),
    ["target.sh", "other working contents"],
  );
  assert.deepEqual(reversed.sections[0].modes, {
    before: "120000",
    after: "100644",
  });
  await rm(path);
  await symlink("../missing", path);
  const changedLink = await readRepository(root);
  assert.deepEqual(
    changedLink.sections[0].lines.map((l) => l.text),
    ["target.sh", "../missing"],
  );
  assert.deepEqual(changedLink.sections[0].modes, {
    before: "120000",
    after: "120000",
  });
});

test("an untracked link and a regular file containing the same target stay distinct", async (t) => {
  const { root } = await fixture(t);
  const path = join(root, "new");
  await writeFile(path, "target.sh");
  const regular = await readRepository(root);
  await rm(path);
  await symlink("target.sh", path);
  const link = await readRepository(root);
  assertModified(regular, link);
  assert.equal(link.files[0].afterText, "target.sh");
  assert.deepEqual(link.sections[0].modes, { before: null, after: "120000" });
});

test("the missing final newline belongs to its source line and changes pass matching", async (t) => {
  const { root, path } = await fixture(t);
  await writeFile(path, "b");
  const missing = await readRepository(root);
  await writeFile(path, "b\n");
  const terminated = await readRepository(root);
  assertModified(missing, terminated);
  assert.deepEqual(
    missing.sections[0].lines.map((l) => [l.old, l.new, !!l.noNewline]),
    [
      [1, null, false],
      [null, 1, true],
    ],
  );
  assert.ok(terminated.sections[0].lines.every((l) => !l.noNewline));
});

test("a missing old terminator never advances new line numbers or becomes a comment anchor", async (t) => {
  const { root, path } = await fixture(t, "a");
  await writeFile(path, "a\nb\n");
  const store = new WorkspaceStore();
  const { files, sections, version } = await store.connect(root);
  assert.deepEqual(
    sections[0].lines.map((l) => [l.old, l.new, !!l.noNewline]),
    [
      [1, null, true],
      [null, 1, false],
      [null, 2, false],
    ],
  );
  await assert.rejects(
    store.cycleAction("comment.create", {
      path: "code.md",
      text: "Beyond the end",
      intent: "note",
      anchor: {
        path: "code.md",
        fileId: files[0].id,
        snapshotId: version,
        side: "after",
        startLine: 3,
        endLine: 3,
      },
    }),
    { code: "INVALID_ANCHOR" },
  );
});

test("full text and unchanged diff context preserve the missing terminator on both sides", async (t) => {
  const { root, path } = await fixture(t, "a\nlast");
  await writeFile(path, "b\nlast");
  const store = new WorkspaceStore();
  const { files, sections, version } = await store.connect(root);
  const line = sections[0].lines.at(-1);
  assert.deepEqual(
    [line.type, line.old, line.new, line.noNewline],
    ["context", 2, 2, true],
  );
  for (const side of ["before", "after"]) {
    const url = new URL(
      `http://localhost/api/snapshots/${version}/files/${files[0].id}/text?side=${side}&start=2`,
    );
    let response;
    await cycleRoute(store, { method: "GET" }, url, {}, (_, value) => {
      response = value;
    });
    assert.equal(response.totalLines, 2);
    assert.deepEqual(response.lines, [
      { number: 2, text: "last", noNewline: true },
    ]);
  }
});

test("reopening a legacy pass recovers missing terminators from retained source without changing its anchors", async (t) => {
  const { root, path } = await fixture(t);
  const stateFile = join(root, ".git", "workspace.json");
  await writeFile(path, "b");
  const old = await readRepository(root);
  // v0.4 retained source but omitted file modes and the missing-newline marker.
  delete old.files[0].before.mode;
  delete old.files[0].after.mode;
  delete old.sections[0].lines[1].noNewline;
  old.sections[0].id = "old-anchor";
  await new ReviewStore(stateFile).capture(old, true);
  const reopened = new ReviewStore(stateFile);
  await reopened.load(root);
  const saved = reopened.getSnapshot(root, old.version);
  assert.equal(saved.sections[0].id, "old-anchor");
  assert.equal(saved.sections[0].lines[1].noNewline, true);
  await writeFile(path, "b\n");
  assertModified(saved, await readRepository(root));
});
