import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { App } from "../../src/App";
import type { Workspace } from "../../src/types";
import { emitRevision } from "./setup";
import { webcrypto } from "node:crypto";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ revision: 0, workspace: null }), {
          headers: { "content-type": "application/json" },
        }),
    ),
  );
});
async function sample() {
  const view = render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: /Try the sample review/ }),
  );
  await screen.findByRole("region", { name: /code diff$/ });
  return view;
}
function builder() {
  fireEvent.click(screen.getAllByRole("button", { name: "Build prompt" })[0]);
  return screen.getByRole("dialog", { name: "Build your next prompt" });
}

test("a new file comment is visible and ready to type under a resolved filter", async () => {
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "Add file comment" }));
  const panel = within(screen.getByRole("dialog", { name: "Review feedback" }));
  fireEvent.change(panel.getByRole("textbox", { name: "Comment text" }), {
    target: { value: "Add a regression test." },
  });
  const filter = panel.getByRole("combobox", { name: "Feedback status" });
  fireEvent.change(filter, { target: { value: "resolved" } });
  expect(panel.queryByRole("textbox", { name: "Comment text" })).toBeNull();
  fireEvent.click(panel.getByRole("button", { name: "Whole-file comment" }));
  expect(filter).toHaveValue("all");
  expect(
    panel.getAllByRole("textbox", { name: "Comment text" })[1],
  ).toHaveFocus();
  fireEvent.click(panel.getByRole("tab", { name: "General instructions" }));
  expect(panel.queryByRole("combobox", { name: "Feedback status" })).toBeNull();
  fireEvent.keyDown(panel.getByRole("tab", { name: "General instructions" }), {
    key: "ArrowLeft",
  });
  expect(panel.getByRole("tab", { name: "This file" })).toHaveFocus();
});

test("editing a resolved comment keeps its editor visible when it reopens", async () => {
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "Add file comment" }));
  const editor = screen.getByRole("textbox", { name: "Comment text" });
  fireEvent.change(editor, { target: { value: "Run tests." } });
  fireEvent.change(screen.getByRole("combobox", { name: "Comment status" }), {
    target: { value: "resolved" },
  });
  const filter = screen.getByRole("combobox", { name: "Feedback status" });
  fireEvent.change(filter, { target: { value: "resolved" } });
  fireEvent.change(editor, { target: { value: "Run unit tests." } });
  expect(editor).toBeVisible();
  expect(filter).toHaveValue("all");
  expect(screen.getByRole("combobox", { name: "Comment status" })).toHaveValue(
    "open",
  );
});

test("an empty builder starts in general instructions without file controls", async () => {
  await sample();
  const dialog = within(builder());
  const field = dialog.getByRole("textbox", { name: "General instructions" });
  expect(field).toHaveFocus();
  expect(dialog.queryByRole("button", { name: "Select all" })).toBeNull();
  expect(
    dialog.queryByRole("checkbox", { name: "Include resolved feedback" }),
  ).toBeNull();
  fireEvent.change(field, { target: { value: "Check error handling." } });
  const preview = dialog.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Prompt preview",
  });
  expect(preview.value).toContain("Check error handling.");
});

test("the preview summary counts only comments included in the export", async () => {
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "Add file comment" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment text" }), {
    target: { value: "Add a test." },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Comment status" }), {
    target: { value: "resolved" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close feedback" }));
  const dialog = within(builder());
  const output = within(
    dialog.getByRole("region", { name: "Generated prompt" }),
  );
  expect(output.queryByText(/1 file/)).toBeNull();
  fireEvent.click(
    dialog.getByRole("checkbox", { name: "Include resolved feedback" }),
  );
  expect(output.getByText("1 comment · 1 file")).toBeVisible();
  expect(dialog.getByRole("button", { name: "Copy prompt" })).toBeEnabled();
});

test("comments autosave, remain separate from review progress, and export in selectable batches", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "Add file comment" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment text" }), {
    target: { value: "Keep the public contract." },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Comment intent" }), {
    target: { value: "keep" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close feedback" }));
  expect(
    screen.getByRole("button", { name: /Review summary: 0 of 10/ }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next step" }));
  fireEvent.click(screen.getByRole("button", { name: "Add section comment" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment text" }), {
    target: { value: "Improve the error label." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close feedback" }));
  const dialog = builder();
  const preview = within(dialog).getByRole("textbox", {
    name: "Prompt preview",
  });
  expect((preview as HTMLTextAreaElement).value).toContain(
    "Keep the public contract.",
  );
  expect((preview as HTMLTextAreaElement).value).toContain(
    "Improve the error label.",
  );
  fireEvent.click(
    within(dialog).getByRole("checkbox", {
      name: /Include pipeline\/serialize.ts/,
    }),
  );
  expect((preview as HTMLTextAreaElement).value).not.toContain(
    "Keep the public contract.",
  );
  expect((preview as HTMLTextAreaElement).value).toContain(
    "Improve the error label.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy prompt" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).not.toContain("Keep the public contract.");
  fireEvent.click(
    within(dialog).getByRole("checkbox", { name: /Include ui\/RunStatus.tsx/ }),
  );
  fireEvent.click(
    within(dialog).getByRole("checkbox", {
      name: /Include pipeline\/serialize.ts/,
    }),
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy prompt" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  expect(writeText.mock.calls[1][0]).toContain("Keep the public contract.");
  expect(writeText.mock.calls[1][0]).not.toContain("Improve the error label.");
  expect(dialog).toBeVisible();
});

test("general instructions announce when the editor reaches its save limit", async () => {
  await sample();
  const dialog = builder();
  const field = within(dialog).getByRole("textbox", {
    name: "General instructions",
  });
  expect(field).toHaveAttribute("maxlength", "50000");
  fireEvent.change(field, { target: { value: "x".repeat(50_000) } });
  expect(field).toHaveAccessibleDescription(/50,000/);
});

test("general-only prompts, clipboard recovery, and successive copies preserve the builder", async () => {
  await sample();
  const writeText = vi
    .fn()
    .mockRejectedValueOnce(new Error("Denied"))
    .mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  const dialog = builder();
  expect(
    within(dialog).getByRole("button", { name: "Copy prompt" }),
  ).toBeDisabled();
  fireEvent.change(
    within(dialog).getByRole("textbox", { name: "General instructions" }),
    { target: { value: "Improve empty states." } },
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy prompt" }));
  expect(
    await within(dialog).findByRole("button", { name: "Select prompt text" }),
  ).toBeVisible();
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Select prompt text" }),
  );
  const preview = within(dialog).getByRole("textbox", {
    name: "Prompt preview",
  }) as HTMLTextAreaElement;
  expect(preview.selectionEnd).toBe(preview.value.length);
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy prompt" }));
  await waitFor(() =>
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Prompt copied",
    ),
  );
  expect(dialog).toBeVisible();
  expect(writeText).toHaveBeenLastCalledWith(
    expect.stringContaining("Improve empty states."),
  );
  fireEvent.click(
    within(dialog).getByRole("checkbox", {
      name: "Include general instructions",
    }),
  );
  expect(
    within(dialog).getByRole("button", { name: "Copy prompt" }),
  ).toBeDisabled();
});

test("feedback and legacy imports survive reopening and deletion does not reimport notes", async () => {
  localStorage.setItem(
    "ordiff.review.v2.demo",
    JSON.stringify({
      version: "pipeline-demo-v1",
      notes: { "status-pipeline": "Saved legacy feedback." },
    }),
  );
  const view = await sample();
  let dialog = builder();
  expect(
    (
      within(dialog).getByRole("textbox", {
        name: "Prompt preview",
      }) as HTMLTextAreaElement
    ).value,
  ).toContain("Saved legacy feedback.");
  fireEvent.click(within(dialog).getByText("Edit feedback"));
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Delete comment" }),
  );
  view.unmount();
  await sample();
  dialog = builder();
  expect(
    within(dialog).getByRole("button", { name: "Copy prompt" }),
  ).toBeDisabled();
  expect(
    JSON.parse(localStorage.getItem("ordiff.review.v2.demo")!).notes[
      "status-pipeline"
    ],
  ).toBe("Saved legacy feedback.");
});

const repo: Workspace = {
  version: "v1",
  repo: {
    path: "/tmp/project",
    name: "project",
    branch: "main",
    source: "git",
  },
  groups: [],
  planStatus: "none",
  sections: [
    {
      id: "first",
      path: "run.ts",
      role: "Code",
      symbol: "@@ -1 +1 @@ run",
      lines: [{ type: "add", old: null, new: 1, text: "new code" }],
    },
    { id: "second", path: "other.ts", role: "Code", lines: [] },
  ],
};
function serve(workspace: Workspace) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ revision: 1, workspace }), {
          headers: { "content-type": "application/json" },
        }),
    ),
  );
}

function savedReview(): Workspace {
  return {
    ...repo,
    repositoryId: "project",
    comparisonId: "working",
    cycle: {
      pass: {
        id: "first",
        snapshotId: repo.version,
        previousPassId: null,
        createdAt: "",
        decisions: {},
        checks: {},
        planRevision: 0,
        groups: [],
        planHistory: [],
      },
      feedback: { general: "Check error handling.", comments: [], revision: 1 },
      latestSnapshotId: repo.version,
      history: [],
      proposals: [],
      batches: [],
      reports: [],
      changes: { matches: {}, removed: [] },
      previousDecisions: {},
      storage: { bytes: 0, snapshots: 1 },
    },
  };
}
const publication = {
  id: "saved-batch",
  count: 0,
  status: "published",
  createdAt: "2026-11-16T12:00:00Z",
};

test("skipped legacy drafts remain readable and the import is not marked complete", async () => {
  const workspace = savedReview();
  workspace.comparison = { kind: "working-tree" };
  const original = JSON.stringify({
    comments: [
      { id: "old", text: "My missing draft", path: "run.ts", intent: "note" },
    ],
    general: "Earlier instructions",
  });
  localStorage.setItem("ordiff.feedback.v1./tmp/project", original);
  vi.stubGlobal("fetch", async () =>
    Response.json({
      workspace,
      revision: 1,
      result: { imported: false, skipped: 1 },
    }),
  );
  render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  const dialog = within(builder());
  fireEvent.click(await dialog.findByText(/Show original drafts/));
  const draft = dialog.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Original drafts",
  });
  expect(draft.value).toContain("My missing draft");
  expect(draft.value).toContain("Earlier instructions");
  expect(localStorage.getItem("ordiff.imported.project.working")).toBeNull();
  expect(localStorage.getItem("ordiff.feedback.v1./tmp/project")).toBe(
    original,
  );
});

test("a previously skipped oversized draft is recoverable without reimporting deleted comments", async () => {
  const workspace = savedReview();
  workspace.comparison = { kind: "working-tree" };
  localStorage.setItem("ordiff.imported.project.working", "true");
  localStorage.setItem(
    "ordiff.feedback.v1./tmp/project",
    JSON.stringify({
      comments: [
        {
          id: "old",
          text: "x".repeat(50_001) + " END",
          path: "run.ts",
          intent: "note",
        },
      ],
    }),
  );
  serve(workspace);
  render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  const dialog = within(builder());
  fireEvent.click(await dialog.findByText(/Show original drafts/));
  expect(
    dialog.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Original drafts",
    }).value,
  ).toContain(" END");
  expect(dialog.queryByRole("checkbox", { name: "Include run.ts" })).toBeNull();
});

test("unmatched historical notes remain recoverable alongside a newer feedback record", async () => {
  const workspace = savedReview();
  workspace.comparison = { kind: "working-tree" };
  localStorage.setItem(
    "ordiff.feedback.v1./tmp/project",
    JSON.stringify({
      comments: [],
      general: "Current instructions",
    }),
  );
  localStorage.setItem(
    "ordiff.review.v2./tmp/project",
    JSON.stringify({
      version: "old",
      notes: { removed: "Preserve my original note" },
    }),
  );
  serve(workspace);
  render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  const dialog = within(builder());
  fireEvent.click(await dialog.findByText(/Show original drafts/));
  expect(
    dialog.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Original drafts",
    }).value,
  ).toContain("Preserve my original note");
});

test("an overlength imported comment remains readable with explicit guidance for edits", async () => {
  const workspace = savedReview();
  const text = "x".repeat(50_001) + " END";
  workspace.cycle!.feedback.comments = [
    { id: "old", text, path: "run.ts", intent: "note", revision: 1 },
  ];
  serve(workspace);
  render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  const dialog = within(builder());
  fireEvent.click(dialog.getByText("Edit feedback"));
  const editor = dialog.getByRole("textbox", { name: "Comment text" });
  expect(editor).toHaveValue(text);
  expect(editor).toHaveAccessibleDescription(/50,000/);
});

test("a published batch has a separate copyable agent instruction", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const workspace = savedReview();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  vi.stubGlobal("fetch", async (_: string, options?: RequestInit) => {
    if (options?.body) workspace.cycle!.batches.push(publication);
    return Response.json({
      workspace,
      revision: options?.body ? 2 : 1,
      result: { id: "saved-batch" },
    });
  });
  render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  const dialog = within(builder());
  fireEvent.click(dialog.getByRole("button", { name: "Publish to MCP" }));
  const instruction = await dialog.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Agent handoff instruction",
  });
  expect(instruction.value).toContain('batchId "saved-batch"');
  expect(dialog.getByRole("status")).toHaveTextContent(/Batch published/);
  fireEvent.click(dialog.getByRole("button", { name: "Copy instruction" }));
  expect(writeText).toHaveBeenCalledWith(instruction.value);
  fireEvent.click(dialog.getByRole("button", { name: "Copy prompt" }));
  expect(writeText).toHaveBeenLastCalledWith(
    expect.stringContaining("Check error handling."),
  );
  workspace.cycle!.batches = [{ ...publication, status: "revoked" }];
  vi.stubGlobal("fetch", async () => Response.json({ workspace, revision: 3 }));
  emitRevision(3);
  await waitFor(() => expect(instruction).not.toBeInTheDocument());
  expect(dialog.queryByRole("button", { name: "Copy instruction" })).toBeNull();
});

test("reopening the builder restores only published instructions, including earlier batches", async () => {
  const workspace = savedReview();
  workspace.cycle!.batches = [
    { ...publication, id: "earlier-batch" },
    publication,
    { ...publication, id: "revoked-batch", status: "revoked" },
  ];
  serve(workspace);
  render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  const dialog = within(builder());
  const instruction = dialog.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Agent handoff instruction",
  });
  expect(instruction.value).toContain('batchId "saved-batch"');
  const batches = dialog.getByRole("combobox", { name: "Published batch" });
  expect(within(batches).getAllByRole("option")).toHaveLength(2);
  fireEvent.change(batches, { target: { value: "earlier-batch" } });
  expect(instruction.value).toContain('batchId "earlier-batch"');
});

test("a stale approval requires refreshing the preview and explicitly publishing again", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const workspace = savedReview();
  const approvals: string[] = [];
  vi.stubGlobal("fetch", async (_: string, options?: RequestInit) => {
    if (!options?.body) return Response.json({ workspace, revision: 2 });
    const { input } = JSON.parse(String(options.body));
    approvals.push(input.previewDigest);
    workspace.cycle!.feedback.general = "Verify cancellation.";
    workspace.cycle!.feedback.revision = 2;
    if (approvals.length === 1)
      return Response.json(
        { code: "PREVIEW_CHANGED", message: "Feedback changed." },
        { status: 409 },
      );
    workspace.cycle!.batches = [publication];
    return Response.json({ workspace, revision: 3, result: publication });
  });
  render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  const dialog = within(builder());
  const publish = dialog.getByRole("button", { name: "Publish to MCP" });
  fireEvent.click(publish);
  const refresh = await dialog.findByRole("button", {
    name: "Refresh preview",
  });
  expect(publish).toBeDisabled();
  expect(dialog.queryByRole("button", { name: "Copy instruction" })).toBeNull();
  fireEvent.click(refresh);
  const preview = dialog.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Prompt preview",
  });
  await waitFor(() => expect(preview.value).toContain("Verify cancellation."));
  expect(approvals).toHaveLength(1);
  fireEvent.click(publish);
  await dialog.findByRole("button", { name: "Copy instruction" });
  expect(approvals[0]).toBeTruthy();
  expect(approvals[1]).not.toEqual(approvals[0]);
});

test("live changes to selected feedback require rechecking while unrelated edits and local saves do not", async () => {
  const workspace = savedReview();
  workspace.cycle!.feedback.comments = [
    {
      id: "a",
      path: "run.ts",
      text: "Handle errors.",
      intent: "change",
      revision: 1,
    },
  ];
  let revision = 1;
  vi.stubGlobal("fetch", async (_: string, options?: RequestInit) => {
    if (options?.body) {
      const { input } = JSON.parse(String(options.body));
      workspace.cycle!.feedback.general = input.text;
      workspace.cycle!.feedback.revision++;
      revision++;
    }
    return Response.json({ workspace, revision });
  });
  render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  const dialog = within(builder());
  const publish = dialog.getByRole("button", { name: "Publish to MCP" });
  const general = dialog.getByRole("textbox", { name: "General instructions" });
  fireEvent.change(general, { target: { value: "Local edit" } });
  fireEvent.blur(general);
  await waitFor(() => expect(publish).toBeEnabled());
  fireEvent.click(
    dialog.getByRole("checkbox", { name: "Include general instructions" }),
  );
  workspace.cycle!.feedback.general = "Private note";
  workspace.cycle!.feedback.revision++;
  emitRevision(++revision);
  await waitFor(() => expect(general).toHaveValue("Private note"));
  expect(publish).toBeEnabled();
  Object.assign(workspace.cycle!.feedback.comments[0], {
    text: "Remote edit",
    revision: 2,
  });
  emitRevision(++revision);
  const preview = dialog.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Prompt preview",
  });
  await waitFor(() => expect(preview.value).toContain("Remote edit"));
  expect(publish).toBeDisabled();
  fireEvent.click(dialog.getByRole("button", { name: "Refresh preview" }));
  await waitFor(() => expect(publish).toBeEnabled());
  workspace.cycle!.pass.id = "new-pass";
  emitRevision(++revision);
  await waitFor(() => expect(publish).toBeDisabled());
});

test("refresh keeps feedback, resets review progress, and requires explicit reassignment", async () => {
  serve(repo);
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Add section comment" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Comment text" }), {
    target: { value: "Handle cancellation." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close feedback" }));
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  const next = {
    ...repo,
    version: "v2",
    sections: [{ ...repo.sections[0], id: "replacement" }, repo.sections[1]],
  };
  serve(next);
  fireEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
  await screen.findByRole("region", { name: "run.ts code diff" });
  expect(
    screen.getByRole("button", { name: /Review summary: 0 of 2/ }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Feedback: 1 comment" }));
  const panel = screen.getByRole("dialog", { name: "Review feedback" });
  expect(within(panel).getByText("Reference needs rechecking")).toBeVisible();
  expect(
    within(panel).getByRole("textbox", { name: "Comment text" }),
  ).toHaveValue("Handle cancellation.");
  fireEvent.click(
    within(panel).getByRole("button", { name: "Reassign to current section" }),
  );
  expect(
    within(panel).queryByText("Reference needs rechecking"),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close feedback" }));
  serve({ ...next, version: "v3", sections: [] });
  fireEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
  await screen.findByText("No changes to review.");
  const dialog = builder();
  expect(
    (
      within(dialog).getByRole("textbox", {
        name: "Prompt preview",
      }) as HTMLTextAreaElement
    ).value,
  ).toContain("no longer in the current diff");
  fireEvent.click(within(dialog).getByText("Edit feedback"));
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Make file comment" }),
  );
  expect(within(dialog).getByText("Whole file")).toBeVisible();
});

test("new feedback is restored after reload and isolated between repositories", async () => {
  serve(repo);
  let view = render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Add file comment" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Comment text" }), {
    target: { value: "Keep this name." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close feedback" }));
  let dialog = builder();
  fireEvent.change(
    within(dialog).getByRole("textbox", { name: "General instructions" }),
    { target: { value: "Run the unit tests." } },
  );
  view.unmount();
  serve({
    ...repo,
    repo: { ...repo.repo, path: "/tmp/another", name: "another" },
  });
  view = render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  dialog = builder();
  expect(
    within(dialog).getByRole("textbox", { name: "General instructions" }),
  ).toHaveValue("");
  expect(
    within(dialog).getByRole("button", { name: "Copy prompt" }),
  ).toBeDisabled();
  view.unmount();
  serve(repo);
  render(<App />);
  await screen.findByRole("button", { name: "Add file comment" });
  dialog = builder();
  const text = (
    within(dialog).getByRole("textbox", {
      name: "Prompt preview",
    }) as HTMLTextAreaElement
  ).value;
  expect(text).toContain("Keep this name.");
  expect(text).toContain("Run the unit tests.");
});

test("Markdown download contains the selected prompt and does not close the builder", async () => {
  await sample();
  const create = vi.fn((_blob: Blob) => "blob:feedback");
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: create,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  const dialog = builder();
  fireEvent.change(
    within(dialog).getByRole("textbox", { name: "General instructions" }),
    { target: { value: "Check the loading state." } },
  );
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Download Markdown" }),
  );
  const blob = create.mock.calls[0][0] as Blob;
  const text = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
  expect(text).toContain("Check the loading state.");
  expect(text).not.toContain("## File:");
  expect(blob.type).toBe("text/markdown;charset=utf-8");
  expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe(
    "data-platform-review-feedback.md",
  );
  expect(dialog).toBeVisible();
});

test("resetting review progress preserves feedback for the next prompt", async () => {
  serve({ ...repo, sections: [repo.sections[0]] });
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Add file comment" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Comment text" }), {
    target: { value: "Keep the new API." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close feedback" }));
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  fireEvent.click(
    screen.getByRole("button", { name: "Start this review again" }),
  );
  expect(
    screen.getByRole("button", { name: /Review summary: 0 of 1/ }),
  ).toBeInTheDocument();
  const dialog = builder();
  expect(
    (
      within(dialog).getByRole("textbox", {
        name: "Prompt preview",
      }) as HTMLTextAreaElement
    ).value,
  ).toContain("Keep the new API.");
});

test("unavailable browser storage keeps feedback usable in the current session", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Quota exceeded");
  });
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "Add file comment" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment text" }), {
    target: { value: "Still available to copy." },
  });
  expect(screen.getByText("Available for this session only")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close feedback" }));
  const dialog = builder();
  expect(
    (
      within(dialog).getByRole("textbox", {
        name: "Prompt preview",
      }) as HTMLTextAreaElement
    ).value,
  ).toContain("Still available to copy.");
});
