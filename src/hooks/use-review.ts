import { useCallback, useEffect, useRef, useState } from "react";
import { cycleRequest } from "../lib/cycle-client";
import * as demo from "../sample-data";
import { createReviewModel } from "../review";
import { useFeedback } from "./use-feedback";
import { isPageHidden } from "../lib/visibility";
import type {
  Checkout,
  McpConfig,
  RecentRepository,
  ReviewAction,
  ReviewDataset,
  ReviewState,
  Theme,
  Workspace,
  WorkspaceResponse,
} from "../types";

const empty: ReviewDataset = { version: "empty", groups: [], sections: [] };
const emptyModel = createReviewModel(empty);
type Session = {
  model: ReturnType<typeof createReviewModel>;
  workspace: Workspace | null;
  mode: "none" | "demo" | "git";
  review: ReviewState;
  undo: {
    kind: "reviewed" | "deferred";
    id: string;
    expiresAt: number;
    decisionRevision?: number;
    previousStatus: "pending" | "reviewed" | "deferred";
    previousNote: string;
    location: Pick<
      ReviewState,
      | "view"
      | "groupId"
      | "activeId"
      | "query"
      | "filter"
      | "revisit"
      | "pathFilter"
      | "changeFilter"
      | "feedbackOnly"
    >;
  } | null;
};
const keyFor = (workspace: Workspace | null, demoMode = false) => {
  if (!demoMode && workspace?.comparisonId && workspace.cycle?.pass.id)
    return `ordiff.navigation.${workspace.comparisonId}.${workspace.cycle.pass.id}`;
  return `ordiff.review.v2.${demoMode ? "demo" : workspace?.repo.path || "none"}`;
};
const messageOf = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "The local service could not complete the request.";
async function api(
  endpoint: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<WorkspaceResponse> {
  const response = await fetch(
    `/api/${endpoint}`,
    body === undefined
      ? { signal }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        },
  );
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error(
      "The local service is unavailable. Reopen Ordiff (or run npm run dev) and try again.",
    );
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      data.error || "The local service could not complete the request.",
    );
  return data;
}
function normalize(
  model: ReturnType<typeof createReviewModel>,
  review: ReviewState,
) {
  if (model.getActiveSection(review)) return review;
  const first = model.getVisibleSections(review)[0];
  return first
    ? model.reduceReview(review, { type: "section", id: first.id })
    : { ...review, activeId: null };
}
export function useReview() {
  const [session, setSession] = useState<Session>(() => ({
    workspace: null,
    mode: "none",
    model: emptyModel,
    review: emptyModel.createReview(),
    undo: null,
  }));
  const current = useRef(session);
  current.current = session;
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return localStorage.getItem("ordiff.appearance") === "dark"
        ? "dark"
        : "light";
    } catch {
      return "light";
    }
  });
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [defaultPath, setDefaultPath] = useState("");
  const [recentRepositories, setRecentRepositories] = useState<
    RecentRepository[]
  >([]);
  const [repositories, setRepositories] = useState<Checkout[]>();
  const [importErrors, setImportErrors] = useState<
    NonNullable<WorkspaceResponse["importErrors"]>
  >([]);
  const updateRegistry = useCallback((data: WorkspaceResponse) => {
    if (data.repositories) setRepositories(data.repositories);
    if (data.importErrors) setImportErrors(data.importErrors);
    if (data.recentRepositories) setRecentRepositories(data.recentRepositories);
  }, []);
  const [mcpConfig, setMcpConfig] = useState<McpConfig | null>(null);
  const [serviceError, setServiceError] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const revision = useRef(-1);
  const generation = useRef(0);
  const syncConnection = useRef<(resync?: boolean) => void>(() => {});
  const writes = useRef(
    new Map<string, { generation: number; notified: boolean }>(),
  );
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const { model } = session;

  const announce = useCallback((message: string) => {
    clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = setTimeout(() => setToast(""), 2500);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const applyWorkspace = useCallback(
    (next: Workspace | null, fromDemo = false) => {
      let saved: unknown;
      try {
        saved = JSON.parse(
          localStorage.getItem(keyFor(next, fromDemo)) ||
            (next?.cycle &&
              localStorage.getItem(`ordiff.review.v2.${next.repo.path}`)) ||
            "null",
        );
      } catch {
        /* Invalid or unavailable saves start fresh. */
      }
      setSession((previous) => {
        const nextModel = next ? createReviewModel(next) : emptyModel;
        const sameDiff =
          previous.workspace?.version === next?.version &&
          previous.workspace?.comparisonId === next?.comparisonId &&
          previous.workspace?.repo.path === next?.repo.path;
        const samePass =
          sameDiff &&
          previous.workspace?.cycle?.pass.id === next?.cycle?.pass.id;
        let review = nextModel.createReview(samePass ? previous.review : saved);
        if (next?.cycle) {
          const decisions = next.cycle.pass.decisions;
          review = {
            ...review,
            reviewed: Object.keys(decisions).filter(
              (id) => decisions[id].status === "reviewed",
            ),
            deferred: Object.keys(decisions).filter(
              (id) => decisions[id].status === "deferred",
            ),
            deferNotes: Object.fromEntries(
              Object.entries(decisions)
                .filter(([, d]) => d.status === "deferred" && d.note)
                .map(([id, d]) => [id, d.note!]),
            ),
            checks: next.cycle.pass.checks,
          };
          if (samePass)
            review = {
              ...review,
              activeId: previous.review.activeId,
              query: previous.review.query,
              filter: previous.review.filter,
              revisit: previous.review.revisit,
              pathFilter: previous.review.pathFilter,
              changeFilter: previous.review.changeFilter,
              feedbackOnly: previous.review.feedbackOnly,
            };
        }
        if (
          (fromDemo &&
            (!saved ||
              (saved as Partial<ReviewState>).version !== next?.version)) ||
          (!previous.workspace?.groups.length &&
            nextModel.groups.length > 0 &&
            sameDiff)
        )
          review = nextModel.reduceReview(review, {
            type: "group",
            id: nextModel.groups[0].id,
          });
        return {
          workspace: next,
          model: nextModel,
          mode: fromDemo ? "demo" : next ? "git" : "none",
          review: normalize(nextModel, review),
          undo: samePass ? previous.undo : null,
        };
      });
    },
    [],
  );
  // A full reconnect can establish a new server epoch. No other response may
  // move the displayed review or checkout list back to an older revision.
  const receive = useCallback(
    (
      data: WorkspaceResponse,
      started: number,
      options: {
        source?: Workspace;
        resyncAt?: number;
        registryOnly?: boolean;
      } = {},
    ) => {
      const { source, resyncAt, registryOnly } = options;
      if (generation.current !== started) return false;
      if (
        source &&
        (busyRef.current ||
          source.comparisonId !== current.current.workspace?.comparisonId ||
          source.comparisonId !== data.workspace?.comparisonId)
      )
        return false;
      if (data.revision < revision.current) {
        if (resyncAt !== revision.current) return false;
        generation.current++;
      }
      if (Number.isInteger(data.revision)) revision.current = data.revision;
      updateRegistry(data);
      if (!data.unchanged && !registryOnly) applyWorkspace(data.workspace);
      return true;
    },
    [applyWorkspace, updateRegistry],
  );

  async function request<T = unknown>(
    workspace: Workspace,
    action: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const id = String(input.clientMutationId || crypto.randomUUID());
    const write = { generation: generation.current, notified: false };
    writes.current.set(id, write);
    try {
      const data = await cycleRequest<T>(
        workspace,
        action,
        {
          ...input,
          clientMutationId: id,
        },
        signal,
      );
      const accepted =
        !signal?.aborted &&
        receive(data, write.generation, { source: workspace });
      return { ...data, accepted };
    } catch (error) {
      // The server may have committed even when its acknowledgement was lost.
      if (write.notified && !signal?.aborted) syncConnection.current(true);
      throw error;
    } finally {
      writes.current.delete(id);
    }
  }
  async function recover(workspace: Workspace) {
    const started = generation.current;
    const data = await api("workspace");
    return { ...data, accepted: receive(data, started, { source: workspace }) };
  }
  const feedback = useFeedback(session.workspace, session.review, {
    request,
    recover,
  });
  const mutationQueue = useRef(Promise.resolve());
  async function cycleAction<T = unknown>(
    action: string,
    input: Record<string, unknown> = {},
  ) {
    const workspace = current.current.workspace;
    if (!workspace?.cycle) throw new Error("Open a local repository first.");
    const data = await request<T>(workspace, action, input);
    if (action === "storage.reset") {
      const result = data.result as { comparisonIds?: string[] };
      feedback.resetRepository(workspace, result.comparisonIds ?? []);
    }
    return data.result;
  }
  function persistDecision(
    id: string,
    status: "pending" | "reviewed" | "deferred",
    expectedRevision?: number,
    note = "",
  ) {
    const workspace = current.current.workspace;
    if (!workspace?.cycle) return;
    const passId = workspace.cycle.pass.id;
    const expected =
      expectedRevision ?? workspace.cycle.pass.decisions[id]?.revision ?? 0;
    mutationQueue.current = mutationQueue.current
      .then(async () => {
        const latest = current.current.workspace;
        if (latest?.cycle?.pass.id !== passId)
          throw new Error(
            "The review pass changed. Please repeat your decision.",
          );
        await cycleAction("decision", {
          passId,
          sectionId: id,
          status,
          expectedRevision: expected,
          note,
        });
      })
      .catch(async (error) => {
        announce(messageOf(error));
        try {
          await recover(workspace);
        } catch {
          /* reconnect will restore server state */
        }
      });
  }
  useEffect(() => {
    if (!session.undo) return;
    const record = session.undo;
    const timer = setTimeout(
      () => {
        setSession((previous) =>
          previous.undo === record ? { ...previous, undo: null } : previous,
        );
      },
      Math.max(0, record.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [session.undo]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("ordiff.appearance", theme);
      localStorage.setItem(
        keyFor(session.workspace, session.mode === "demo"),
        JSON.stringify({
          ...session.review,
          deferNotes: session.workspace?.cycle
            ? undefined
            : session.review.deferNotes,
          theme,
        }),
      );
    } catch {
      setStorageAvailable(false);
    }
  }, [session, theme]);
  useEffect(() => {
    let active = true,
      pending = false,
      dirty = false;
    let stream: EventSource | undefined;
    let abort = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    async function load(incremental = false) {
      if (!active || isPageHidden() || current.current.mode === "demo") return;
      if (pending) {
        dirty = true;
        return;
      }
      if (busyRef.current) return;
      pending = true;
      const started = generation.current;
      const resyncAt = incremental ? undefined : revision.current;
      const signal = abort.signal;
      try {
        const data = await api(
          `workspace${incremental ? `?since=${revision.current}` : ""}`,
          undefined,
          signal,
        );
        if (!active || signal.aborted) return;
        // Connection metadata remains useful even if a newer repository request superseded this snapshot.
        if (data.defaultPath) setDefaultPath(data.defaultPath);
        if (data.mcpConfig) setMcpConfig(data.mcpConfig);
        if (!receive(data, started, { resyncAt })) return;
        if (data.unchanged) return;
        setServiceError(data.restoreError || "");
        {
          const previous = current.current.workspace;
          if (
            previous &&
            data.workspace &&
            previous.repo.path === data.workspace.repo.path &&
            previous.version !== data.workspace.version
          )
            announce(
              "Diff updated. Review progress starts fresh for these changes.",
            );
        }
      } catch (error) {
        if (
          active &&
          !signal.aborted &&
          started === generation.current &&
          !incremental
        )
          setServiceError(messageOf(error));
      } finally {
        pending = false;
        if (dirty && active && !isPageHidden()) {
          dirty = false;
          void load(true);
        }
      }
    }
    function connect() {
      if (
        !active ||
        isPageHidden() ||
        stream ||
        busyRef.current ||
        current.current.mode === "demo"
      )
        return;
      stream = new EventSource("/api/events");
      stream.onmessage = (event) => {
        delay = 1000;
        try {
          const next = JSON.parse(event.data);
          if (next.type === "scan-failed") {
            const displayed = current.current.workspace;
            if (
              displayed &&
              next.repositoryId === displayed.repositoryId &&
              next.comparisonId === displayed.comparisonId
            )
              announce(
                "Automatic change detection failed. Use Refresh diff to check for changes.",
              );
            return;
          }
          if (
            !Number.isInteger(next.revision) ||
            next.revision <= revision.current
          )
            return;
          const displayed = current.current.workspace;
          const background =
            next.repositoryId &&
            (next.repositoryId !== displayed?.repositoryId ||
              next.comparisonId !== displayed?.comparisonId);
          if (
            background &&
            next.type &&
            next.type !== "workspace-updated" &&
            next.revision === revision.current + 1 &&
            !pending &&
            !busyRef.current
          ) {
            if (next.repositories) setRepositories(next.repositories);
            revision.current = next.revision;
            return;
          }
          const write = writes.current.get(next.clientMutationId);
          // The writer receives this revision with its POST. Other windows and
          // gaps in the event stream still need a fresh workspace.
          if (
            !background &&
            write?.generation === generation.current &&
            next.revision === revision.current + 1
          ) {
            write.notified = true;
            return;
          }
          void load(true);
        } catch {
          /* A reconnect always resynchronizes the workspace. */
        }
      };
      stream.onerror = () => {
        stream?.close();
        stream = undefined;
        if (active && !isPageHidden()) {
          retry = setTimeout(() => {
            connect();
            void load();
          }, delay);
          delay = Math.min(delay * 2, 60000);
        }
      };
    }
    function synchronize(resync = false) {
      clearTimeout(retry);
      if (
        isPageHidden() ||
        busyRef.current ||
        current.current.mode === "demo"
      ) {
        stream?.close();
        stream = undefined;
        if (isPageHidden() || current.current.mode === "demo") {
          abort.abort();
          abort = new AbortController();
        }
      } else {
        connect();
        if (resync) void load();
      }
    }
    const visibilityChanged = () => synchronize(true);
    syncConnection.current = synchronize;
    visibilityChanged();
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("ordiff:visibility", visibilityChanged);
    return () => {
      active = false;
      abort.abort();
      stream?.close();
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("ordiff:visibility", visibilityChanged);
      syncConnection.current = () => {};
    };
  }, [announce, receive]);
  useEffect(() => {
    syncConnection.current();
  }, [session.mode, busy]);
  function dispatch(action: ReviewAction) {
    if (action.type === "set-reviewed")
      persistDecision(action.id, action.reviewed ? "reviewed" : "pending");
    if (action.type === "defer")
      persistDecision(action.id, "deferred", undefined, action.note);
    if (action.type === "check" && current.current.workspace?.cycle) {
      const next = model.reduceReview(current.current.review, action);
      void cycleAction("checks", {
        passId: current.current.workspace.cycle.pass.id,
        checks: next.checks,
        expectedRevision:
          current.current.workspace.cycle.pass.checksRevision || 0,
      }).catch((error) => announce(messageOf(error)));
    }
    setSession((previous) => {
      const nextModel = previous.model;
      return {
        ...previous,
        undo: action.type === "set-reviewed" ? null : previous.undo,
        review: normalize(
          nextModel,
          nextModel.reduceReview(previous.review, action),
        ),
      };
    });
  }
  function decideAndContinue(kind: "reviewed" | "deferred", note = "") {
    const { review, workspace } = current.current;
    const active = model.getActiveSection(review);
    if (!active) return;
    const { id } = active;
    const previousStatus = review.reviewed.includes(id)
      ? "reviewed"
      : review.deferred?.includes(id)
        ? "deferred"
        : "pending";
    const previousNote = review.deferNotes?.[id] ?? "";
    const changed =
      previousStatus !== kind || (kind === "deferred" && previousNote !== note);
    if (changed) persistDecision(id, kind, undefined, note);
    const {
      view,
      groupId,
      activeId,
      query,
      filter,
      revisit,
      pathFilter,
      changeFilter,
      feedbackOnly,
    } = review;
    const undo: Session["undo"] = changed
      ? {
          id,
          kind,
          previousStatus,
          previousNote,
          expiresAt: Date.now() + 6000,
          decisionRevision:
            (workspace?.cycle?.pass.decisions[id]?.revision || 0) + 1,
          location: {
            view,
            groupId,
            activeId,
            query,
            filter,
            revisit,
            pathFilter,
            changeFilter,
            feedbackOnly,
          },
        }
      : null;
    setSession((previous) => {
      if (previous.workspace !== workspace || previous.review.activeId !== id)
        return previous;
      return {
        ...previous,
        review: normalize(model, model.advance(previous.review, kind, note)),
        undo: undo ?? previous.undo,
      };
    });
  }
  function undoLastMark() {
    const { undo } = current.current;
    if (!undo || undo.expiresAt <= Date.now()) return;
    const { id, previousStatus, decisionRevision, location } = undo;
    persistDecision(id, previousStatus, decisionRevision, undo.previousNote);
    setSession((previous) => {
      if (previous.undo !== undo) return previous;
      const review = model.reduceReview(
        previous.review,
        previousStatus === "deferred"
          ? { type: "defer", id, note: undo.previousNote }
          : {
              type: "set-reviewed",
              id,
              reviewed: previousStatus === "reviewed",
            },
      );
      // An agent can replace the reading path while Undo is available.
      let restored = model.reduceReview(
        { ...review, ...location },
        { type: "section", id },
      );
      if (!model.getActiveSection(restored))
        restored = {
          ...restored,
          view: "all",
          query: "",
          filter: "all",
          pathFilter: "",
          changeFilter: "",
          feedbackOnly: false,
        };
      return {
        ...previous,
        undo: null,
        review: normalize(model, restored),
      };
    });
  }
  async function connectRepository(
    path: string,
    observedActivityId?: string | null,
    comparisonId?: string,
  ): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    const started = ++generation.current;
    try {
      const data = await api("repository", {
        path: path.trim(),
        observedActivityId,
        comparisonId,
      });
      return receive(data, started);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function removeRecentRepository(path: string): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    const started = ++generation.current;
    try {
      const data = await api("recent-repositories/remove", { path });
      return receive(data, started, { registryOnly: true });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function retryScan() {
    const workspace = current.current.workspace;
    if (!workspace?.comparisonId) return;
    // Retrying a background capture should leave the current pass open.
    await api(`comparisons/${workspace.comparisonId}/capture`, {
      repositoryId: workspace.repositoryId,
      comparisonId: workspace.comparisonId,
    });
    if (current.current.workspace?.comparisonId === workspace.comparisonId)
      await recover(workspace);
  }
  async function refreshDiff() {
    if (busyRef.current) return;
    if (session.mode === "demo") {
      announce(
        "The sample diff is fixed. Open a local repository for live changes.",
      );
      return;
    }
    busyRef.current = true;
    setBusy(true);
    const started = ++generation.current;
    try {
      const data = await api("refresh", {
        repositoryId: session.workspace?.repositoryId,
        comparisonId: session.workspace?.comparisonId,
      });
      const changed =
        current.current.workspace?.version !== data.workspace?.version;
      if (!receive(data, started)) return;
      announce(
        changed
          ? "Diff updated. Review progress starts fresh for these changes."
          : "You’re looking at the latest working changes.",
      );
    } catch (error) {
      announce(messageOf(error));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function disconnect(): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    const started = ++generation.current;
    try {
      if (session.mode === "git") {
        const data = await api("disconnect", {
          repositoryId: session.workspace?.repositoryId,
        });
        return receive({ ...data, workspace: null }, started);
      }
      applyWorkspace(null);
      return true;
    } catch (error) {
      announce(messageOf(error));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  function startDemo() {
    generation.current++;
    applyWorkspace(
      {
        version: demo.DIFF_VERSION,
        groups: demo.groups,
        sections: demo.sections,
        repo: {
          name: "data-platform",
          path: "demo",
          branch: "feature/pipeline-status",
          source: "demo",
        },
        planStatus: "sample",
      },
      true,
    );
  }
  function browse(reviewed: boolean) {
    setSession((previous) => {
      const nextModel = previous.model;
      const activeId =
        (reviewed
          ? nextModel.sections[0]
          : nextModel.sections.find(
              (section) => !previous.review.reviewed.includes(section.id),
            )
        )?.id || null;
      return {
        ...previous,
        review: {
          ...previous.review,
          view: "all",
          filter: reviewed ? "reviewed" : "unreviewed",
          pathFilter: "",
          changeFilter: "",
          feedbackOnly: false,
          revisit: true,
          query: "",
          activeId,
        },
      };
    });
  }
  function restart() {
    if (current.current.workspace?.cycle) {
      void cycleAction("pass.restart").catch((error) =>
        announce(messageOf(error)),
      );
      return;
    }
    setSession((previous) => ({
      ...previous,
      undo: null,
      review: previous.model.createReview(),
    }));
  }
  function clearFilters() {
    setSession((previous) => {
      const nextModel = previous.model;
      return {
        ...previous,
        review: normalize(
          nextModel,
          nextModel.reduceReview(
            {
              ...previous.review,
              query: "",
              filter: "all",
              pathFilter: "",
              changeFilter: "",
              feedbackOnly: false,
            },
            { type: "view", view: "all" },
          ),
        ),
      };
    });
  }
  const requestGeneration = generation.current;
  function applyReviewResult(next: Workspace | null, version: number) {
    if (next && next.repo.path === current.current.workspace?.repo.path)
      receive({ workspace: next, revision: version }, requestGeneration);
  }
  return {
    ...session,
    state: session.review,
    feedback,
    theme,
    toggleTheme: () =>
      setTheme((value) => (value === "light" ? "dark" : "light")),
    storageAvailable,
    defaultPath,
    recentRepositories,
    repositories,
    importErrors,
    retryImports: async () => {
      const data = await api("handoffs/import", {});
      if (
        requestGeneration === generation.current &&
        data.revision >= revision.current
      )
        updateRegistry(data);
    },
    mcpConfig,
    serviceError,
    busy,
    toast,
    announce,
    dispatch,
    markAndContinue: () => decideAndContinue("reviewed"),
    deferAndContinue: (note?: string) => decideAndContinue("deferred", note),
    cycleAction,
    refreshFeedback: async () => {
      const workspace = current.current.workspace;
      if (!workspace?.cycle || !(await recover(workspace)).accepted)
        throw new Error("Reopen the intended review to refresh its feedback.");
    },
    applyWorkspace: applyReviewResult,
    canUndo: !!session.undo,
    undoLastMark,
    connectRepository,
    removeRecentRepository,
    retryScan,
    refreshDiff,
    disconnect,
    startDemo,
    browse,
    restart,
    clearFilters,
  };
}
export type ReviewController = ReturnType<typeof useReview>;
