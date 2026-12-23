import test from "node:test";
import assert from "node:assert/strict";
import {
  createFeedback,
  reduceFeedback,
  captureSection,
  feedbackFiles,
  feedbackStatus,
} from "../src/feedback.ts";
import { buildPrompt } from "../src/prompt.ts";

const section = {
  id: "one",
  path: "src/run.ts",
  symbol: "@@ -10,2 +10,3 @@ run",
  lines: [
    { type: "remove", old: 10, new: null, text: "old" },
    { type: "add", old: null, new: 10, text: "new" },
    { type: "context", old: 11, new: 11, text: "context" },
  ],
};
const workspace = {
  version: "v1",
  repo: {
    path: "/work/project",
    branch: "main",
    name: "project",
    source: "git",
  },
  sections: [section],
  groups: [],
};
const comment = (id, path, text, intent = "change", anchor) => ({
  id,
  path,
  text,
  intent,
  ...(anchor ? { section: anchor } : {}),
});

const changeRequest = (id, text) =>
  comment(id, section.path, text, "change", captureSection(section, "v1"));

test("feedback groups nonempty comments by file without repeating shared sections", () => {
  let state = createFeedback();
  for (const item of [
    comment("a", "src/run.ts", "Keep the wording.", "keep"),
    changeRequest("b", "Fix the result."),
    comment("blank", "empty.ts", " \n "),
  ]) {
    state = reduceFeedback(state, { type: "add", comment: item });
  }
  assert.deepEqual(
    feedbackFiles(state).map((file) => [file.path, file.comments.length]),
    [["src/run.ts", 2]],
  );
  state = reduceFeedback(state, {
    type: "update",
    id: "a",
    patch: { text: "Keep the label.", intent: "note" },
  });
  assert.equal(state.comments[0].text, "Keep the label.");
  state = reduceFeedback(state, { type: "remove", id: "b" });
  assert.equal(feedbackFiles(state)[0].comments.length, 1);
});

test("legacy notes import once as contextual section comments and preserve captured ranges", () => {
  const state = createFeedback(undefined, workspace, {
    one: "Existing note",
    unknown: "Cannot locate",
  });
  assert.equal(state.comments.length, 1);
  assert.equal(state.comments[0].intent, "note");
  assert.deepEqual(state.comments[0].section, {
    id: "one",
    version: "v1",
    hunk: "@@ -10,2 +10,3 @@ run",
    oldRange: [10, 11],
    newRange: [10, 11],
  });
  const deleted = reduceFeedback(state, {
    type: "remove",
    id: state.comments[0].id,
  });
  assert.equal(
    createFeedback(JSON.parse(JSON.stringify(deleted)), workspace, {
      one: "Existing note",
    }).comments.length,
    0,
  );
});

test("captured references survive changed diffs and can be explicitly reassigned or made file-level", () => {
  const item = changeRequest("a", "Adjust this.");
  const changed = {
    ...workspace,
    version: "v2",
    sections: [{ ...section, id: "replacement" }],
  };
  assert.equal(feedbackStatus(item, workspace), "current");
  assert.equal(feedbackStatus(item, changed), "stale-section");
  assert.equal(
    feedbackStatus(item, { ...changed, sections: [] }),
    "missing-file",
  );
  let state = createFeedback({
    comments: [item],
    general: "Shared instructions",
  });
  state = reduceFeedback(state, {
    type: "update",
    id: "a",
    patch: { section: captureSection(changed.sections[0], "v2") },
  });
  assert.equal(feedbackStatus(state.comments[0], changed), "current");
  state = reduceFeedback(state, {
    type: "update",
    id: "a",
    patch: { section: undefined },
  });
  assert.equal(state.comments[0].section, undefined);
  assert.equal(state.general, "Shared instructions");
});

test("prompt exports only selected commented files with verbatim intent and captured references", () => {
  const state = createFeedback({
    general: "Use the existing tests.\nKeep this second line.",
    comments: [
      changeRequest("one", "Handle empty input.\n  Preserve indentation."),
      comment("two", section.path, "The public name works.", "keep"),
      comment("three", section.path, "Called by the CLI.", "note"),
      comment("secret", "excluded.ts", "Do not export me."),
    ],
  });
  const prompt = buildPrompt(workspace, state, {
    paths: [section.path, section.path],
    includeGeneral: true,
  });
  for (const expected of [
    workspace.repo.path,
    "Use the existing tests.\nKeep this second line.",
    "Handle empty input.\n  Preserve indentation.",
    section.symbol,
    "original L10–11; working L10–11",
    "### Keep", "### Change", "### Note",
  ]) assert.ok(prompt.includes(expected), `Missing from prompt: ${expected}`);
  assert.doesNotMatch(prompt, /excluded\.ts|Do not export me/);
  assert.equal(prompt.match(/Handle empty input/g).length, 1);
  assert.equal(
    prompt,
    buildPrompt(workspace, state, {
      paths: [section.path],
      includeGeneral: true,
    }),
  );
});

test("general-only, file-only, and empty selections export independently, including stale warnings", () => {
  const state = createFeedback({
    general: "Tighten up the UI.",
    comments: [changeRequest("a", "Fix this.")],
  });
  const general = buildPrompt(workspace, state, {
    paths: [],
    includeGeneral: true,
  });
  assert.ok(general.includes("Tighten up the UI."));
  assert.equal(general.includes("src/run.ts"), false);
  const file = buildPrompt({ ...workspace, sections: [] }, state, {
    paths: [section.path],
    includeGeneral: false,
  });
  assert.equal(file.includes("Tighten up the UI."), false);
  assert.ok(
    file.includes("needs rechecking") &&
      file.includes("no longer in the current diff"),
  );
  assert.equal(
    buildPrompt(workspace, state, { paths: [], includeGeneral: false }),
    "",
  );
  assert.equal(
    buildPrompt(workspace, createFeedback({ general: " \n ", comments: [] }), {
      paths: [],
      includeGeneral: true,
    }),
    "",
  );
});

test("capturing a large section does not overflow the call stack", () => {
  const large = {
    ...section,
    lines: Array.from({ length: 150000 }, (_, i) => ({
      old: null,
      new: i + 1,
      type: "add",
      text: "",
    })),
  };
  assert.deepEqual(captureSection(large, "v1").newRange, [1, 150000]);
});

test("prompt validation reads the diff once for many references, including stale ones", () => {
  let reads = 0;
  const sections = Array.from({ length: 100 }, (_, i) => ({
    get id() { reads++; return String(i); },
    path: "code.ts",
  }));
  const comments = sections.map(({ id }) =>
    comment(id, "code.ts", "Check", "note", { id, hunk: id, version: "v1" }),
  );
  reads = 0;
  const prompt = buildPrompt(
    { ...workspace, sections: sections.slice(1) },
    { general: "", comments },
    { paths: ["code.ts"], includeGeneral: false },
  );
  assert.equal(prompt.match(/needs rechecking/g).length, 1);
  assert.ok(reads <= sections.length * 2, `read section IDs ${reads} times`);
});
