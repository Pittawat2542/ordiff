import { useEffect, useMemo, useRef, useState } from "react";
import { MAX_COMMENT_LENGTH } from "../../shared/prompt.js";
import {
  captureSection,
  createFeedback,
  feedbackFiles,
  reduceFeedback,
} from "../feedback";
import { cycleRequest } from "../lib/cycle-client";
import type {
  DiffSection,
  FeedbackAction,
  FeedbackAnchor,
  FeedbackComment,
  FeedbackState,
  ReviewState,
  Workspace,
  WorkspaceResponse,
} from "../types";
type Patch = Partial<
  Pick<FeedbackComment, "text" | "intent" | "section" | "anchor" | "status">
>;
type Pending = {
  kind: "create" | "update" | "delete" | "general";
  id: string;
  expectedRevision: number;
  generation: number;
  mutationId: string;
  comment?: FeedbackComment;
  patch?: Patch;
  text?: string;
};
type ServerFeedback = FeedbackState & { revision?: number };
type Outbox = {
  repositoryId?: string;
  resetId: string | null;
  savedDraft: string | null;
  edits: Map<string, Pending>;
  timer?: ReturnType<typeof setTimeout>;
  running?: AbortController;
  sending?: string;
  error?: string;
  legacy?: { message: string; raw: string };
};
type SaveResponse = WorkspaceResponse & {
  accepted?: boolean;
  result?: unknown;
};
type FeedbackClient = {
  request: (
    workspace: Workspace,
    action: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<SaveResponse>;
  recover: (workspace: Workspace) => Promise<SaveResponse>;
};
const fields = ["text", "intent", "status", "section", "anchor"] as const;
// Preserve an explicit clear across JSON round trips. An omitted field means
// "leave this value alone" both when overlaying drafts and when saving them.
function encodePatch(patch: Patch = {}) {
  return Object.fromEntries(
    Object.entries(patch).map(([field, value]) => [field, value ?? null]),
  );
}

function acknowledge(
  edits: Map<string, Pending>,
  sent: Pending,
  server: FeedbackState & { revision: number },
) {
  const pending = edits.get(sent.id);
  if (!pending) return;
  const current = server.comments.find((comment) => comment.id === sent.id);
  const newer = pending.generation !== sent.generation;
  if (current && (pending.kind === "create" || pending.kind === "update")) {
    // Editing content reopens the comment. A subsequent resolve must be a
    // separate status-only update, even when both edits were debounced.
    const creating = pending.kind === "create";
    const desired = (creating ? pending.comment : pending.patch) ?? {};
    const reopened =
      current.status === "open" &&
      desired.status &&
      desired.status !== "open" &&
      (creating || Object.keys(desired).some((k) => k !== "status"));
    const remaining = fields.filter((field) => {
      if (!newer && !(reopened && field === "status")) return false;
      if (!creating && !Object.hasOwn(desired, field)) return false;
      if (field !== "anchor" && field !== "section")
        return desired[field] !== current[field];
      return JSON.stringify(desired[field]) !== JSON.stringify(current[field]);
    });
    if (remaining.length) {
      edits.set(sent.id, {
        ...pending,
        kind: "update",
        patch: Object.fromEntries(
          remaining.map((field) => [field, desired[field]]),
        ),
        expectedRevision: current.revision ?? 0,
        mutationId: newer ? pending.mutationId : crypto.randomUUID(),
      });
      return;
    }
  } else if (newer) {
    pending.expectedRevision =
      sent.kind === "general" ? server.revision : (current?.revision ?? 0);
    return;
  }
  edits.delete(sent.id);
}

function overlay(
  server: ServerFeedback,
  edits: Map<string, Pending>,
): FeedbackState {
  let value = structuredClone(server);
  for (const edit of edits.values()) {
    if (edit.kind === "general") value.general = edit.text || "";
    else if (edit.kind === "delete")
      value.comments = value.comments.filter((c) => c.id !== edit.id);
    else if (edit.kind === "create" && edit.comment) {
      value.comments = value.comments.filter((c) => c.id !== edit.id);
      value.comments.push(edit.comment);
    } else if (edit.kind === "update") {
      if (!value.comments.some((c) => c.id === edit.id) && edit.comment)
        value.comments.push(edit.comment);
      value.comments = value.comments.map((c) =>
        c.id === edit.id ? { ...c, ...edit.patch } : c,
      );
    }
  }
  return value;
}
export function useFeedback(
  workspace: Workspace | null,
  review: ReviewState,
  client?: FeedbackClient,
) {
  const records = useRef(new Map<string, FeedbackState>()),
    servers = useRef(new Map<string, ServerFeedback>()),
    outboxes = useRef(new Map<string, Outbox>());
  const [, render] = useState(0),
    [storageAvailable, setStorageAvailable] = useState(true);
  const key = workspace
    ? `ordiff.feedback.v1.${workspace.repo.source === "demo" ? "demo" : workspace.comparisonId || workspace.repo.path}`
    : "";
  const resetId = workspace?.cycle?.resetId ?? null;
  const request: FeedbackClient["request"] = client?.request ?? cycleRequest;
  if (key && !records.current.has(key)) {
    let saved: unknown,
      savedDraft: string | null = null,
      draft: {
        resetId?: string | null;
        edits?: Pending[];
        general?: string;
        revision?: number;
      } | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(key) || "null");
      savedDraft = localStorage.getItem(`${key}.draft`);
      draft = JSON.parse(savedDraft || "null");
      if (draft && (draft.resetId ?? null) !== resetId) draft = null;
    } catch {
      /* use durable server records */
    }
    const server = structuredClone(
      workspace?.cycle?.feedback ||
        createFeedback(saved, workspace, review.notes),
    );
    servers.current.set(key, server);
    const edits = new Map<string, Pending>();
    if (draft?.edits) {
      for (const edit of draft.edits)
        if (
          edit &&
          ["create", "update", "delete", "general"].includes(edit.kind)
        ) {
          if (edit.patch?.anchor === null) edit.patch.anchor = undefined;
          if (edit.patch?.section === null) edit.patch.section = undefined;
          edits.set(edit.id, edit);
        }
    } else if (draft) {
      // Recover early-format drafts conservatively, retaining their captured revisions.
      const recovered = createFeedback(draft);
      if (
        typeof draft.general === "string" &&
        recovered.general !== server.general
      )
        edits.set("$general", {
          kind: "general",
          id: "$general",
          text: recovered.general,
          expectedRevision: draft.revision ?? 0,
          generation: 1,
          mutationId: crypto.randomUUID(),
        });
      for (const comment of recovered.comments) {
        const current = server.comments.find((c) => c.id === comment.id);
        if (JSON.stringify(current) !== JSON.stringify(comment))
          edits.set(comment.id, {
            kind: current ? "update" : "create",
            id: comment.id,
            expectedRevision: comment.revision || 0,
            generation: 1,
            mutationId: crypto.randomUUID(),
            comment,
            patch: Object.fromEntries(
              fields.map((field) => [field, comment[field]]),
            ),
          });
      }
    }
    outboxes.current.set(key, {
      repositoryId: workspace?.repositoryId,
      resetId,
      savedDraft: draft ? savedDraft : null,
      edits,
      error: edits.size ? "Recovered unsaved draft — Retry" : undefined,
    });
    records.current.set(key, edits.size ? overlay(server, edits) : server);
  }
  const state = records.current.get(key) || createFeedback();
  const queue = outboxes.current.get(key);
  function notify(error?: string) {
    if (queue) queue.error = error;
    render((n) => n + 1);
  }
  function save(acknowledging = false) {
    if (!queue || outboxes.current.get(key) !== queue) return;
    try {
      // Real reviews live in the checkout store. Only unsent changes need a
      // browser copy, while the sample has no server-side storage.
      if (!workspace?.cycle) {
        localStorage.setItem(key, JSON.stringify(records.current.get(key)));
        return;
      }
      localStorage.removeItem(key);
      const draftKey = `${key}.draft`;
      // A delayed response must not replace a newer draft from another tab.
      // Compare the exact snapshot, including each edit's mutation ID.
      if (
        (acknowledging || !queue.edits.size) &&
        localStorage.getItem(draftKey) !== queue.savedDraft
      )
        return;
      const edits = [...queue.edits.values()].map((edit) =>
        edit.patch ? { ...edit, patch: encodePatch(edit.patch) } : edit,
      );
      const draft = edits.length ? JSON.stringify({ resetId, edits }) : null;
      if (draft) localStorage.setItem(draftKey, draft);
      else localStorage.removeItem(draftKey);
      queue.savedDraft = draft;
    } catch {
      setStorageAvailable(false);
    }
  }
  function resetRepository(w: Workspace, comparisonIds?: string[]) {
    const ids = new Set(comparisonIds);
    if (w.comparisonId) ids.add(w.comparisonId);
    for (const [k, box] of outboxes.current) {
      if (!w.repositoryId || box.repositoryId !== w.repositoryId) continue;
      if (!comparisonIds && box.resetId === w.cycle?.resetId) continue;
      ids.add(k.slice("ordiff.feedback.v1.".length));
      clearTimeout(box.timer);
      box.running?.abort();
      outboxes.current.delete(k);
      records.current.delete(k);
      servers.current.delete(k);
    }
    render((n) => n + 1);
    // Only the tab that confirmed deletion clears shared browser storage.
    // Another tab may resume much later, after new drafts have been written.
    if (!comparisonIds) return;
    try {
      for (const id of [...ids, w.repo.path]) {
        localStorage.removeItem(`ordiff.feedback.v1.${id}`);
        localStorage.removeItem(`ordiff.feedback.v1.${id}.draft`);
        localStorage.removeItem(`ordiff.imported.${w.repositoryId}.${id}`);
      }
      localStorage.removeItem(`ordiff.review.v2.${w.repo.path}`);
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith("ordiff.navigation.") && ids.has(k.split(".")[2]))
          localStorage.removeItem(k);
      }
    } catch {
      setStorageAvailable(false);
    }
  }
  useEffect(() => {
    if (!workspace?.cycle || !queue) return;
    if (queue.resetId !== resetId) {
      resetRepository(workspace);
      return;
    }
    servers.current.set(key, structuredClone(workspace.cycle.feedback));
    records.current.set(key, overlay(workspace.cycle.feedback, queue.edits));
    render((n) => n + 1);
  }, [workspace?.cycle?.feedback, key, queue, resetId]);
  useEffect(() => {
    if (
      !queue ||
      !workspace?.cycle ||
      workspace.comparison?.kind !== "working-tree"
    )
      return;
    const marker = `ordiff.imported.${workspace.repositoryId}.${workspace.comparisonId}`;
    let raw = "";
    function warn(message: string) {
      if (!queue || outboxes.current.get(key) !== queue) return;
      queue.legacy = { message, raw };
      render((n) => n + 1);
    }
    try {
      const completed = localStorage.getItem(marker);
      if (completed === "complete") return;
      const feedbackText = localStorage.getItem(
        `ordiff.feedback.v1.${workspace.repo.path}`,
      );
      const reviewText = localStorage.getItem(
        `ordiff.review.v2.${workspace.repo.path}`,
      );
      if (!feedbackText && !reviewText) return;
      raw = [feedbackText, reviewText].filter(Boolean).join("\n\n");
      const saved = JSON.parse(feedbackText ?? "null");
      const savedReview = JSON.parse(reviewText ?? "null");
      const notes = savedReview?.notes || {};
      const feedback = createFeedback(saved, workspace, notes);
      const dropped =
        (saved?.comments != null &&
          (!Array.isArray(saved.comments) ||
            saved.comments.length !== feedback.comments.length)) ||
        (saved?.general != null && typeof saved.general !== "string") ||
        Object.entries(notes).some(
          ([id, note]) =>
            typeof note !== "string" ||
            (note.trim() &&
              !feedback.comments.some(
                (c) => c.id === `legacy-${id}` && c.text === note,
              )),
        );
      const warning =
        "Some older drafts could not be imported. Copy any missing feedback from the original.";
      if (completed) {
        // Earlier versions silently marked invalid and oversized drafts as
        // imported. Offer the original without restoring deleted comments.
        if (
          dropped ||
          feedback.comments.some(
            (comment) =>
              comment.text.length > MAX_COMMENT_LENGTH &&
              !workspace.cycle!.feedback.comments.some(
                (c) => c.path === comment.path && c.text === comment.text,
              ),
          )
        )
          warn(warning);
        return;
      }
      let installationId = localStorage.getItem("ordiff.installation");
      if (!installationId) {
        installationId = crypto.randomUUID();
        localStorage.setItem("ordiff.installation", installationId);
      }
      void request(workspace, "import", {
        installationId,
        feedback,
        review: savedReview,
      })
        .then(({ result }) => {
          if (outboxes.current.get(key) !== queue) return;
          if (dropped || (result as { skipped?: number } | undefined)?.skipped)
            warn(warning);
          else localStorage.setItem(marker, "complete");
        })
        .catch((error) =>
          warn(`Couldn’t import older drafts. ${error.message}`),
        );
    } catch {
      if (raw)
        warn(
          "Couldn’t read older drafts. Copy any missing feedback from the original.",
        );
      else setStorageAvailable(false);
    }
  }, [workspace?.comparisonId]);
  async function flush() {
    if (!workspace?.cycle || !queue || outboxes.current.get(key) !== queue)
      return;
    clearTimeout(queue.timer);
    const { edits } = queue;
    if (!edits.size || queue.running) return;
    const controller = new AbortController();
    queue.running = controller;
    notify();
    try {
      for (const id of [...edits.keys()]) {
        const sent = edits.get(id);
        if (!sent) continue;
        queue.sending = id;
        let action: string, input: Record<string, unknown>;
        if (sent.kind === "create") {
          action = "comment.create";
          input = { ...sent.comment };
        } else if (sent.kind === "update") {
          action = "comment.update";
          input = {
            id: sent.id,
            expectedRevision: sent.expectedRevision,
            patch: encodePatch(sent.patch),
          };
        } else if (sent.kind === "delete") {
          action = "comment.delete";
          input = { id: sent.id, expectedRevision: sent.expectedRevision };
        } else {
          action = "general";
          input = { text: sent.text, expectedRevision: sent.expectedRevision };
        }
        const data = await request(
          workspace,
          action,
          {
            ...input,
            clientMutationId: sent.mutationId,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const server = data.workspace!.cycle!.feedback;
        if (data.accepted !== false) servers.current.set(key, server);
        acknowledge(edits, sent, server);
        records.current.set(key, overlay(servers.current.get(key)!, edits));
        save(true);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      try {
        const data = client
          ? await client.recover(workspace)
          : await (await fetch("/api/workspace")).json();
        if (
          !controller.signal.aborted &&
          data.accepted !== false &&
          data.workspace?.comparisonId === workspace.comparisonId
        )
          servers.current.set(key, data.workspace.cycle.feedback);
      } catch {
        /* retain captured revisions until reconnect */
      }
      if (!controller.signal.aborted)
        queue.error =
          error instanceof Error ? error.message : "Save failed — Retry";
    } finally {
      queue.running = undefined;
      queue.sending = undefined;
      if (!controller.signal.aborted) {
        render((n) => n + 1);
        if (!queue.error && edits.size) schedule(queue);
      }
    }
  }
  function schedule(box: Outbox) {
    clearTimeout(box.timer);
    if (box.edits.size && !box.running)
      box.timer = setTimeout(() => void flush(), 400);
  }
  function dispatch(action: FeedbackAction) {
    if (!queue || outboxes.current.get(key) !== queue) return;
    const previous = records.current.get(key)!,
      next = reduceFeedback(previous, action);
    records.current.set(key, next);
    if (workspace?.cycle) {
      const edits = queue.edits,
        id =
          action.type === "general"
            ? "$general"
            : action.type === "add"
              ? action.comment.id
              : action.id,
        existing = edits.get(id),
        server = servers.current.get(key)!;
      const edit: Pending = {
        kind:
          action.type === "add"
            ? "create"
            : action.type === "remove"
              ? "delete"
              : action.type === "general"
                ? "general"
                : "update",
        id,
        expectedRevision:
          existing?.expectedRevision ??
          (id === "$general"
            ? server.revision || 0
            : previous.comments.find((c) => c.id === id)?.revision || 0),
        generation: (existing?.generation || 0) + 1,
        mutationId: crypto.randomUUID(),
      };
      if (action.type === "add") edit.comment = action.comment;
      else if (action.type === "update") {
        if (existing?.kind === "create") {
          edit.kind = "create";
          edit.comment = next.comments.find((c) => c.id === id)!;
        } else {
          edit.comment = next.comments.find((c) => c.id === id);
          edit.patch = {
            ...existing?.patch,
            ...action.patch,
            ...(fields.some(
              (f) => f !== "status" && Object.hasOwn(action.patch, f),
            )
              ? { status: "open" as const }
              : {}),
          };
        }
      } else if (action.type === "general") edit.text = action.text;
      if (
        action.type === "remove" &&
        existing?.kind === "create" &&
        queue.sending !== id
      )
        edits.delete(id);
      else edits.set(id, edit);
      notify();
      schedule(queue);
    } else render((n) => n + 1);
    save();
  }
  useEffect(
    () => () => {
      for (const box of outboxes.current.values()) {
        clearTimeout(box.timer);
        box.running?.abort();
      }
    },
    [],
  );
  function add(
    section: DiffSection,
    scope: "file" | "section",
    anchor?: FeedbackAnchor,
  ) {
    const id = crypto.randomUUID();
    dispatch({
      type: "add",
      comment: {
        id,
        path: section.path,
        text: "",
        intent: "change",
        status: "open",
        ...(scope === "section"
          ? { section: captureSection(section, workspace!.version) }
          : {}),
        ...(anchor ? { anchor } : {}),
      },
    });
    return id;
  }
  function setQuickNote(section: DiffSection, text: string) {
    const id = `legacy-${section.id}`;
    if (records.current.get(key)?.comments.some((c) => c.id === id))
      dispatch({ type: "update", id, patch: { text } });
    else
      dispatch({
        type: "add",
        comment: {
          id,
          path: section.path,
          text,
          intent: "note",
          status: "open",
          section: captureSection(section, workspace!.version),
        },
      });
  }
  const files = useMemo(() => feedbackFiles(state), [state.comments]);
  const saving = !!(queue?.edits.size || queue?.running);
  return {
    state,
    files,
    key,
    storageAvailable,
    legacy: queue?.legacy,
    saveStatus: queue?.error || (saving ? "Saving…" : "Saved locally"),
    conflict: !!queue?.error,
    canPublish: !queue?.error && !saving,
    resetRepository,
    flush,
    dispatch,
    add,
    setQuickNote,
    count: files.reduce((sum, file) => sum + file.comments.length, 0),
    useLatest: () => {
      const server = servers.current.get(key);
      if (server) {
        queue?.edits.clear();
        records.current.set(key, structuredClone(server));
        save();
        notify();
      }
    },
    saveAsCopies: () => {
      const server = servers.current.get(key) || createFeedback(),
        desired = records.current.get(key)!,
        edits = queue!.edits;
      const changedIds = new Set(edits.keys());
      edits.clear();
      records.current.set(key, structuredClone(server));
      for (const c of desired.comments.filter(
        (c) => changedIds.has(c.id) && c.text.trim(),
      ))
        dispatch({
          type: "add",
          comment: {
            ...c,
            id: crypto.randomUUID(),
            revision: undefined,
            status: "open",
          },
        });
      if (changedIds.has("$general"))
        dispatch({
          type: "general",
          text: [server.general, desired.general].filter(Boolean).join("\n\n"),
        });
      void flush();
    },
    update: (id: string, patch: Patch) =>
      dispatch({ type: "update", id, patch }),
    remove: (id: string) => dispatch({ type: "remove", id }),
    setGeneral: (text: string) => dispatch({ type: "general", text }),
  };
}
export type FeedbackController = ReturnType<typeof useFeedback>;
