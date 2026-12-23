import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useFeedback } from "../../src/hooks/use-feedback";
import { useReview } from "../../src/hooks/use-review";
import { createReviewModel } from "../../src/review";
import type { Workspace } from "../../src/types";
import { emitRevision, emptyCycle, pendingResponse } from "./setup";

function checkout(name = "A", pass = "first"): Workspace {
  return {
    version: "snapshot",
    repo: { name, path: "/" + name, source: "git", branch: "main" },
    repositoryId: name,
    comparisonId: name + "-comparison",
    comparison: { kind: "commits", beforeRef: "a", afterRef: "b" },
    sections: [{ id: "one", role: "Code", path: "one.ts" }],
    groups: [],
    planStatus: "none",
    cycle: emptyCycle("snapshot", pass),
  };
}

const reply = (workspace: Workspace, revision = 1, result: unknown = {}) =>
  Response.json({
    workspace,
    revision,
    result,
    repositories: [
      { name: workspace.cycle!.pass.id, path: workspace.repo.path },
    ],
  });

async function openReview(
  fetcher: (url: string, options?: RequestInit) => Promise<Response>,
) {
  vi.stubGlobal("fetch", fetcher);
  const hook = renderHook(useReview);
  await waitFor(() =>
    expect(hook.result.current.workspace?.repo.name).toBe("A"),
  );
  return hook;
}

afterEach(() => vi.useRealTimers());

test("autosave sends each draft once to the comparison where it was written", async () => {
  vi.useFakeTimers();
  const a = checkout(),
    b = checkout("B");
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const { comparisonId, repositoryId, action, input } = JSON.parse(
      String(options.body),
    );
    writes.push(
      [url, repositoryId, comparisonId, action, input.text].join(" "),
    );
    const updated = checkout(repositoryId);
    updated.cycle!.feedback = {
      comments: [],
      general: input.text,
      revision: 1,
    };
    return reply(updated, 2);
  });
  const { result, rerender } = renderHook(
    (w) => useFeedback(w, createReviewModel(w).createReview()),
    { initialProps: a },
  );
  act(() => result.current.setGeneral("first"));
  rerender(b);
  act(() => result.current.setGeneral("second"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(writes).toEqual([
    "/api/cycle A A-comparison general first",
    "/api/cycle B B-comparison general second",
  ]);
  rerender(a);
  expect(result.current.saveStatus).toBe("Saved locally");
  expect(localStorage.getItem(result.current.key + ".draft")).toBeNull();
});

test("cancelling the only unsent comment leaves publishing available", () => {
  const w = checkout();
  const { result } = renderHook(() =>
    useFeedback(w, createReviewModel(w).createReview()),
  );
  act(() => {
    const id = result.current.add(w.sections[0], "file");
    result.current.remove(id);
  });
  expect(result.current.saveStatus).toBe("Saved locally");
  expect(result.current.canPublish).toBe(true);
});

test("an early draft recovers unsent general instructions alongside comments", () => {
  const w = checkout();
  localStorage.setItem(
    "ordiff.feedback.v1.A-comparison.draft",
    JSON.stringify({
      general: "Remember accessibility checks.",
      comments: [
        { id: "old", text: "Keep this.", path: "one.ts", intent: "keep" },
      ],
    }),
  );
  const { result } = renderHook(() =>
    useFeedback(w, createReviewModel(w).createReview()),
  );
  expect(result.current.state.general).toBe("Remember accessibility checks.");
  expect(result.current.state.comments[0].text).toBe("Keep this.");
  expect(result.current.canPublish).toBe(false);
});

test("reset clears saved feedback and unsent edits across this repository only", async () => {
  const w = checkout(),
    fresh = checkout("A", "fresh");
  const actions: string[] = [];
  const { result } = await openReview(async (_, options) => {
    if (!options?.body) return reply(w);
    const { action, input } = JSON.parse(String(options.body));
    actions.push(action);
    if (action === "storage.reset")
      return reply(fresh, 3, {
        reset: true,
        comparisonIds: ["A-comparison", "A-old"],
      });
    w.cycle!.feedback.general = input.text;
    return reply(w, 2);
  });
  act(() => result.current.feedback.setGeneral("saved"));
  await act(() => result.current.feedback.flush());
  const key = result.current.feedback.key;
  const old = "ordiff.feedback.v1.A-old",
    other = "ordiff.feedback.v1.B-comparison";
  localStorage.setItem(old, "old");
  localStorage.setItem(other, "safe");
  vi.useFakeTimers();
  act(() => result.current.feedback.setQuickNote(w.sections[0], "pending"));
  await act(() =>
    result.current.cycleAction("storage.reset", { confirmRepository: "A" }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(actions).toEqual(["general", "storage.reset"]);
  expect(result.current.feedback.state.comments).toHaveLength(0);
  for (const k of [key, key + ".draft", old])
    expect(localStorage.getItem(k)).toBeNull();
  expect(localStorage.getItem(other)).toBe("safe");
});

test("a delayed autosave response cannot restore feedback after a reset", async () => {
  const late = pendingResponse(),
    saved = checkout();
  saved.cycle!.feedback.general = "deleted";
  const { result } = await openReview(async (_, options) => {
    if (!options?.body) return reply(checkout());
    if (JSON.parse(String(options.body)).action === "storage.reset")
      return reply(checkout("A", "fresh"), 3, {
        reset: true,
        comparisonIds: ["A-comparison"],
      });
    return late.promise;
  });
  act(() => result.current.feedback.setGeneral("deleted"));
  let saving!: Promise<void>;
  act(() => {
    saving = result.current.feedback.flush();
  });
  await act(() =>
    result.current.cycleAction("storage.reset", { confirmRepository: "A" }),
  );
  await act(async () => {
    late.release(reply(saved, 2));
    await saving;
  });
  expect(result.current.workspace?.cycle?.pass.id).toBe("fresh");
  expect(result.current.feedback.state.general).toBe("");
  expect(localStorage.getItem(result.current.feedback.key)).toBeNull();
});

test("a failed reset leaves the draft recoverable", async () => {
  const { result } = await openReview(async (_, options) =>
    options?.body
      ? Response.json({ message: "Reset failed" }, { status: 409 })
      : reply(checkout()),
  );
  vi.useFakeTimers();
  act(() => result.current.feedback.setGeneral("keep"));
  await act(async () => {
    await expect(result.current.cycleAction("storage.reset")).rejects.toThrow(
      "Reset failed",
    );
  });
  expect(result.current.feedback.state.general).toBe("keep");
  expect(
    localStorage.getItem(result.current.feedback.key + ".draft"),
  ).toContain("keep");
});

test("a delayed decision cannot replace a newer review pass or registry", async () => {
  const late = pendingResponse();
  let current = checkout(),
    revision = 1;
  const { result } = await openReview(async (_, options) =>
    options?.body ? late.promise : reply(current, revision),
  );
  let saving!: Promise<unknown>;
  act(() => {
    saving = result.current.cycleAction("decision");
  });
  current = checkout("A", "newer");
  revision = 3;
  await act(async () => {
    emitRevision(3);
  });
  expect(result.current.workspace?.cycle?.pass.id).toBe("newer");
  await act(async () => {
    late.release(reply(checkout(), 2));
    await saving;
  });
  expect(result.current.workspace?.cycle?.pass.id).toBe("newer");
  expect(result.current.repositories?.[0].name).toBe("newer");
});

test("a response from the first visit to A cannot overwrite a later visit", async () => {
  const late = pendingResponse();
  const { result } = await openReview(async (url, options) => {
    if (url === "/api/cycle") return late.promise;
    if (url === "/api/repository") {
      const path = JSON.parse(String(options?.body)).path;
      return path === "/B"
        ? reply(checkout("B"), 2)
        : reply(checkout("A", "returned"), 3);
    }
    return reply(checkout());
  });
  let saving!: Promise<unknown>;
  act(() => {
    saving = result.current.cycleAction("decision");
  });
  await act(() => result.current.connectRepository("/B"));
  await act(() => result.current.connectRepository("/A"));
  await act(async () => {
    late.release(reply(checkout(), 4));
    await saving;
  });
  expect(result.current.workspace?.cycle?.pass.id).toBe("returned");
  expect(result.current.repositories?.[0].name).toBe("returned");
});

test("resuming the page accepts a restarted server with a lower revision", async () => {
  let current = checkout(),
    revision = 21;
  const { result } = await openReview(async () => reply(current, revision));
  current = checkout("A", "restarted");
  revision = 1;
  await act(async () => {
    fireEvent(document, new Event("visibilitychange"));
  });
  expect(result.current.workspace?.cycle?.pass.id).toBe("restarted");
});

test("a local save consumes its event once while a second client reloads", async () => {
  const reads: string[] = [];
  let w = checkout(),
    revision = 1;
  const fetcher = async (url: string, options?: RequestInit) => {
    if (!options?.body) {
      reads.push(url);
      return reply(w, revision);
    }
    const { input } = JSON.parse(String(options.body));
    w = checkout();
    w.cycle!.feedback.general = input.text;
    revision = 2;
    emitRevision(2, {
      repositoryId: "A",
      comparisonId: "A-comparison",
      type: "feedback-updated",
      clientMutationId: input.clientMutationId,
    });
    return reply(w, revision);
  };
  const writer = await openReview(fetcher),
    reader = await openReview(fetcher);
  reads.length = 0;
  act(() => writer.result.current.feedback.setGeneral("sent"));
  await act(() => writer.result.current.feedback.flush());
  expect(reader.result.current.feedback.state.general).toBe("sent");
  expect(writer.result.current.feedback.state.general).toBe("sent");
  expect(reads).toEqual(["/api/workspace?since=1"]);
});

test("writes include the active reset token before and after deleting review data", async () => {
  const fresh = checkout("A", "fresh");
  fresh.cycle!.resetId = "second";
  const tokens: unknown[] = [];
  const { result } = await openReview(async (_, options) => {
    if (!options?.body) return reply(checkout());
    tokens.push(JSON.parse(String(options.body)).input.resetId);
    return reply(fresh, 1 + tokens.length, {
      reset: true,
      comparisonIds: ["A-comparison"],
    });
  });
  await act(() =>
    result.current.cycleAction("storage.reset", { confirmRepository: "A" }),
  );
  act(() => result.current.feedback.setGeneral("new"));
  await act(() => result.current.feedback.flush());
  expect(tokens).toEqual([null, "second"]);
});

test("same-snapshot saves apply the returned review while retaining the diff", async () => {
  const w = checkout();
  const { result } = await openReview(async (_, options) => {
    if (!options?.body) return reply(w);
    const { knownSnapshotId } = JSON.parse(String(options.body));
    if (knownSnapshotId !== "snapshot")
      return Response.json({}, { status: 400 });
    const updated = checkout("A", "second");
    return Response.json({
      revision: 2,
      result: updated.cycle!.pass,
      reviewUpdate: {
        version: "snapshot",
        cycle: updated.cycle,
        groups: [],
        planStatus: "none",
      },
    });
  });
  const sections = result.current.workspace!.sections;
  await act(() => result.current.cycleAction("pass.restart"));
  expect(result.current.workspace?.cycle?.pass.id).toBe("second");
  expect(result.current.workspace?.sections).toBe(sections);
});

test("saved checkout comments are not duplicated in browser storage", async () => {
  const w = checkout();
  const { result } = await openReview(async (_, options) => {
    if (!options?.body) return reply(w);
    const updated = checkout();
    updated.cycle!.feedback.general = "saved";
    return reply(updated, 2);
  });
  act(() => result.current.feedback.setGeneral("saved"));
  await act(() => result.current.feedback.flush());
  expect(result.current.feedback.state.general).toBe("saved");
  expect(localStorage.getItem(result.current.feedback.key)).toBeNull();
});

test("an autosave starting during a slow checkout switch cannot cancel the switch", async () => {
  const opening = pendingResponse();
  const { result } = await openReview(async (url) => {
    if (url === "/api/repository") return opening.promise;
    if (url === "/api/cycle") return reply(checkout(), 3);
    return reply(checkout());
  });
  vi.useFakeTimers();
  act(() => result.current.feedback.setGeneral("queued in A"));
  let switching!: Promise<boolean>;
  act(() => {
    switching = result.current.connectRepository("/B");
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  await act(async () => {
    opening.release(reply(checkout("B"), 2));
    await switching;
  });
  expect(result.current.workspace?.repo.name).toBe("B");
});

test("a delayed save cannot replace newer feedback delivered over the event stream", async () => {
  const late = pendingResponse(),
    saved = checkout();
  saved.cycle!.feedback.general = "old";
  let current = checkout(),
    revision = 1;
  const { result } = await openReview(async (_, options) =>
    options?.body ? late.promise : reply(current, revision),
  );
  act(() => result.current.feedback.setGeneral("old"));
  let saving!: Promise<void>;
  act(() => {
    saving = result.current.feedback.flush();
  });
  revision = 3;
  current = checkout("A", "newer");
  current.cycle!.feedback.general = "new";
  await act(async () => {
    emitRevision(3);
  });
  await act(async () => {
    late.release(reply(saved, 2));
    await saving;
  });
  expect(result.current.workspace?.cycle?.pass.id).toBe("newer");
  expect(result.current.feedback.state.general).toBe("new");
});

test("a tab resuming after a reset preserves a newer draft in another tab", async () => {
  const initial = checkout(),
    fresh = checkout("A", "fresh");
  fresh.cycle!.resetId = "new";
  const oldTab = renderHook(
    (w) => useFeedback(w, createReviewModel(w).createReview()),
    { initialProps: initial },
  );
  const newTab = renderHook(() =>
    useFeedback(fresh, createReviewModel(fresh).createReview()),
  );
  act(() => newTab.result.current.setGeneral("written after reset"));
  oldTab.rerender(fresh);
  expect(localStorage.getItem(newTab.result.current.key + ".draft")).toContain(
    "written after reset",
  );
});

test("an older save cannot remove a newer unsent draft in another tab", async () => {
  const w = checkout();
  const late = pendingResponse();
  vi.stubGlobal("fetch", () => late.promise);
  const open = () =>
    renderHook(() => useFeedback(w, createReviewModel(w).createReview()));
  const first = open(),
    second = open();
  act(() => first.result.current.setGeneral("earlier"));
  let saving!: Promise<void>;
  act(() => {
    saving = first.result.current.flush();
  });
  act(() => second.result.current.setGeneral("keep this draft"));
  await act(async () => {
    const saved = checkout();
    saved.cycle!.feedback.general = "earlier";
    late.release(reply(saved, 2));
    await saving;
  });
  first.unmount();
  second.unmount();
  const reopened = open();
  expect(reopened.result.current.state.general).toBe("keep this draft");
  expect(reopened.result.current.canPublish).toBe(false);
});

test.each([
  ["making a file comment", undefined],
  ["reassigning a comment", { id: "one", version: "snapshot", hunk: "new" }],
] as const)("%s survives reloading before autosave", async (_, section) => {
  const w = checkout();
  w.cycle!.feedback.comments.push({
    id: "c",
    revision: 1,
    path: "one.ts",
    text: "Keep",
    intent: "keep",
    section: { id: "old", version: "old", hunk: "old" },
    anchor: {
      snapshotId: "old",
      fileId: "file",
      path: "one.ts",
      sectionId: "old",
    },
  });
  const open = () =>
    renderHook(() => useFeedback(w, createReviewModel(w).createReview()));
  const first = open();
  act(() => first.result.current.update("c", { anchor: undefined, section }));
  first.unmount();
  const reopened = open();
  const restored = reopened.result.current.state.comments[0];
  expect(restored.anchor).toBeUndefined();
  expect(restored.section).toEqual(section);
  let patch;
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    patch = JSON.parse(String(options.body)).input.patch;
    return reply(w, 2);
  });
  await act(() => reopened.result.current.flush());
  expect(patch).toEqual({
    anchor: null,
    section: section ?? null,
    status: "open",
  });
});

test.each(["before", "during"])(
  "resolving %s an edit save sends only the remaining status change",
  async (when) => {
    const w = checkout();
    const comment = {
      id: "comment",
      path: "one.ts",
      text: "Before",
      intent: "change" as const,
      status: "open" as const,
      revision: 1,
    };
    w.cycle!.feedback.comments.push(comment);
    const first = pendingResponse();
    const patches: unknown[] = [];
    const updated = checkout();
    updated.cycle!.feedback.comments.push({
      ...comment,
      text: "Updated",
      revision: 2,
    });
    vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
      const { input } = JSON.parse(String(options.body));
      patches.push(input.patch);
      if (patches.length === 1) return first.promise;
      const saved = structuredClone(updated);
      const server = saved.cycle!.feedback.comments[0];
      // The review store reopens any comment whose content is edited.
      server.status = "text" in input.patch ? "open" : input.patch.status;
      server.revision = input.expectedRevision + 1;
      return reply(saved, 3);
    });
    const { result } = renderHook(() =>
      useFeedback(w, createReviewModel(w).createReview()),
    );
    act(() => result.current.update("comment", { text: "Updated" }));
    const resolve = () =>
      act(() => result.current.update("comment", { status: "resolved" }));
    if (when === "before") resolve();
    let saving!: Promise<void>;
    act(() => {
      saving = result.current.flush();
    });
    if (when === "during") resolve();
    await act(async () => {
      first.release(reply(updated, 2));
      await saving;
    });
    await act(() => result.current.flush());
    expect(patches[1]).toEqual({ status: "resolved" });
    expect(result.current.state.comments[0]).toMatchObject({
      text: "Updated",
      status: "resolved",
      revision: 3,
    });
    expect(result.current.canPublish).toBe(true);
  },
);

test("a same-snapshot save keeps indexed code and refreshes feedback filters", async () => {
  const w = checkout();
  const { result } = await openReview(async (_, options) => {
    if (!options?.body) return reply(w);
    w.cycle!.feedback.comments.push({
      id: "c", path: "one.ts", text: "Check", intent: "note",
    });
    return Response.json({
      revision: 2,
      reviewUpdate: { version: w.version, groups: [], cycle: w.cycle },
    });
  });
  const section = result.current.model.sections[0];
  act(() => result.current.dispatch({ type: "facets", feedbackOnly: true }));
  expect(result.current.state.activeId).toBeNull();
  await act(() => result.current.cycleAction("comment.create"));
  expect(result.current.state.activeId).toBe("one");
  expect(result.current.model.sections[0]).toBe(section);
});

test("navigation storage restores location without copying the server's decisions and checks", async () => {
  const w = checkout();
  w.sections.push({ id: "two", path: "two.ts", role: "Code" });
  w.cycle!.pass.decisions.one = { status: "reviewed", revision: 1 };
  w.cycle!.pass.checks = { one: [0] };
  const first = await openReview(async () => reply(w));
  act(() => first.result.current.dispatch({ type: "next" }));
  first.unmount();
  const saved = JSON.parse(localStorage.getItem("ordiff.navigation.A-comparison.first")!);
  expect(saved.activeId).toBe("two");
  expect(saved).not.toHaveProperty("reviewed");
  expect(saved).not.toHaveProperty("checks");
  const reopened = await openReview(async () => reply(w));
  expect(reopened.result.current.state).toMatchObject({
    activeId: "two", reviewed: ["one"], checks: { one: [0] },
  });
});

test("continuing from the summary remembers the selected behavior", () => {
  const { result } = renderHook(useReview);
  act(() => result.current.startDemo());
  act(() => result.current.dispatch({ type: "group", id: "retry-runs" }));
  act(() => result.current.browse(false));
  expect(result.current.state.activeId).toBe("status-pipeline");
  expect(result.current.state.groupId).toBe("retry-runs");
});

test("Undo after a plan replacement leaves the new behaviors reachable", async () => {
  const w = checkout();
  w.sections.push({ id: "two", path: "two.ts", role: "Code" });
  w.groups = [{ id: "original", title: "First", description: "", sections: ["one"] }];
  const { result } = await openReview(async () => reply(w));
  await act(async () => { result.current.markAndContinue(); });
  const changed = { ...w, groups: [{ id: "changed", title: "Next", description: "", sections: ["two"] }] };
  act(() => result.current.applyWorkspace(changed, 2));
  await act(async () => { result.current.undoLastMark(); });
  expect(result.current.state.activeId).toBe("one");
  expect(result.current.state.groupId).toBe("changed");
});
