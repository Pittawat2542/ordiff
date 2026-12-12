import type {
  ReviewAction,
  ReviewDataset,
  ReviewSection,
  ReviewState,
  ReviewStatus,
  Workspace,
} from "./types";

export function createReviewModel(dataset: ReviewDataset) {
  const DIFF_VERSION = dataset.version;
  const groups = dataset.groups || [];
  const firstGroup = new Map<string, string>();
  for (const group of groups)
    for (const id of group.sections)
      if (!firstGroup.has(id)) firstGroup.set(id, group.id);
  const sections: ReviewSection[] = (dataset.sections || []).map((section) => ({
    ...section,
    checklist: section.checklist || [],
    lines: section.lines || [],
    group: firstGroup.get(section.id) || null,
  }));
  const sectionById = Object.fromEntries(
    sections.map((section) => [section.id, section]),
  );
  const groupById = Object.fromEntries(
    groups.map((group) => [group.id, group]),
  );
  const guidedOrder = [...firstGroup.keys()].filter((id) => sectionById[id]);
  const reviewOrder = [
    ...new Set([...guidedOrder, ...sections.map((s) => s.id)]),
  ];
  const searchable = new Map<string, string>();
  const visibleByState = new WeakMap<ReviewState, ReviewSection[]>();
  const reviewedIds = new WeakMap<string[], Set<string>>();
  function reviewedSet(state: ReviewState) {
    let ids = reviewedIds.get(state.reviewed);
    if (!ids) {
      ids = new Set(state.reviewed);
      reviewedIds.set(state.reviewed, ids);
    }
    return ids;
  }

  function createReview(saved?: unknown): ReviewState {
    const candidate =
      saved && typeof saved === "object" ? (saved as Partial<ReviewState>) : {};
    const source = candidate.version === DIFF_VERSION ? candidate : {};
    const reviewed = Array.isArray(source.reviewed)
      ? [...new Set(source.reviewed.filter((id) => sectionById[id]))]
      : [];
    const notes: Record<string, string> = {};
    const deferNotes: Record<string, string> = {};
    const checks: Record<string, number[]> = {};
    for (const section of sections) {
      if (typeof source.deferNotes?.[section.id] === "string")
        deferNotes[section.id] = source.deferNotes[section.id].slice(0, 2000);
      if (typeof source.notes?.[section.id] === "string")
        notes[section.id] = source.notes[section.id].slice(0, 2000);
      if (Array.isArray(source.checks?.[section.id]))
        checks[section.id] = [
          ...new Set(
            source.checks[section.id].filter(
              (index) =>
                Number.isInteger(index) &&
                index >= 0 &&
                index < section.checklist.length,
            ),
          ),
        ];
    }
    let activeId: string | null =
      source.activeId && sectionById[source.activeId]
        ? source.activeId
        : sections[0]?.id || null;
    const groupId =
      source.groupId && groupById[source.groupId]
        ? source.groupId
        : groups[0]?.id || null;
    const view =
      source.view &&
      ["behavior", "all", "ungrouped", "deferred", "since"].includes(
        source.view,
      ) &&
      (source.view !== "behavior" || groups.length)
        ? source.view
        : groups.length
          ? "behavior"
          : "all";
    if (
      view === "behavior" &&
      !groupById[groupId || ""]?.sections.includes(activeId || "")
    )
      activeId = groupById[groupId || ""]?.sections[0] || null;
    return {
      version: DIFF_VERSION,
      view,
      groupId,
      activeId,
      reviewed,
      deferred: (Array.isArray(source.deferred) ? source.deferred : []).filter(
        (id) => sectionById[id] && !reviewed.includes(id),
      ),
      notes,
      deferNotes,
      checks,
      theme: candidate.theme === "dark" ? "dark" : "light",
      query: "",
      filter: "all",
      revisit: false,
    };
  }

  function getActiveSection(state: ReviewState) {
    return getVisibleSections(state).find((s) => s.id === state.activeId);
  }

  function getProgress(state: ReviewState, groupId: string | null = null) {
    const ids =
      groupId && groupById[groupId]
        ? [...new Set(groupById[groupId].sections)]
        : reviewOrder;
    const done = reviewedSet(state);
    const reviewed = ids.filter((id) => done.has(id)).length;
    return {
      reviewed,
      total: ids.length,
      percent: ids.length ? Math.round((reviewed / ids.length) * 100) : 0,
    };
  }

  function searchText(section: ReviewSection) {
    let text = searchable.get(section.id);
    if (text === undefined) {
      text = [
        section.path,
        section.title,
        section.role,
        section.explanation || "",
        section.group ? groupById[section.group].title : "ungrouped",
        ...section.lines.map((line) => line.text),
      ]
        .join(" ")
        .toLowerCase();
      searchable.set(section.id, text);
    }
    return text;
  }

  function getVisibleSections(state: ReviewState) {
    const cached = visibleByState.get(state);
    if (cached) return cached;
    let visible =
      state.query.trim() || ["all", "since", "deferred"].includes(state.view)
        ? sections
        : state.view === "ungrouped"
          ? sections.filter((section) => !section.group)
          : (groupById[state.groupId || ""]?.sections || [])
              .map((id) => sectionById[id])
              .filter(Boolean);
    const query = state.query.trim().toLowerCase();
    if (query) visible = visible.filter((s) => searchText(s).includes(query));
    if (state.filter === "reviewed" || state.filter === "unreviewed") {
      const done = reviewedSet(state);
      visible = visible.filter(
        (s) => done.has(s.id) === (state.filter === "reviewed"),
      );
    }
    if (state.view === "deferred" || state.filter === "deferred") {
      const deferred = new Set(state.deferred);
      visible = visible.filter((s) => deferred.has(s.id));
    }
    if (state.pathFilter)
      visible = visible.filter((s) => s.path === state.pathFilter);
    const cycle = (dataset as Workspace).cycle;
    if (state.changeFilter)
      visible = visible.filter(
        (s) =>
          (cycle?.changes.matches[s.id]?.kind || "added") ===
          state.changeFilter,
      );
    if (state.feedbackOnly) {
      const paths = new Set(
        cycle?.feedback.comments
          .filter((c) => c.status !== "resolved" && c.text.trim())
          .map((c) => c.path),
      );
      visible = visible.filter((s) => paths.has(s.path));
    }
    if (state.view === "since")
      visible = [...visible].sort(
        (a, b) =>
          Number(cycle?.changes.matches[a.id]?.kind === "unchanged") -
          Number(cycle?.changes.matches[b.id]?.kind === "unchanged"),
      );
    visibleByState.set(state, visible);
    return visible;
  }

  function navigationOrder(state: ReviewState) {
    if (
      state.view === "behavior" &&
      !state.query.trim() &&
      state.filter === "all" &&
      !state.pathFilter &&
      !state.changeFilter &&
      !state.feedbackOnly
    )
      return guidedOrder;
    return getVisibleSections(state).map((section) => section.id);
  }

  function advance(
    state: ReviewState,
    decision: "reviewed" | "deferred",
    note = "",
  ): ReviewState {
    const active = getActiveSection(state);
    if (!active) return state;
    const review = reduceReview(
      state,
      decision === "deferred"
        ? { type: "defer", id: active.id, note }
        : { type: "set-reviewed", id: active.id, reviewed: true },
    );
    const done = reviewedSet(review);
    const deferred = new Set(review.deferred);
    const position = reviewOrder.indexOf(active.id);
    let target: string | undefined;
    // Follow the reading path once, preferring pending work to deferred work.
    for (let step = 1; step <= reviewOrder.length; step++) {
      const id = reviewOrder[(position + step) % reviewOrder.length];
      if (done.has(id)) continue;
      if (!deferred.has(id)) {
        target = id;
        break;
      }
      target ??= id;
    }
    if (!target) return review;

    let view = review.view;
    if (decision === "deferred" && deferred.has(target)) view = "deferred";
    else if (view === "deferred" && !deferred.has(target)) view = "all";
    else if (view === "behavior" && !sectionById[target].group)
      view = "ungrouped";
    else if (view === "ungrouped" && sectionById[target].group) view = "all";
    const next = reduceReview(
      { ...review, view },
      { type: "section", id: target },
    );
    return getActiveSection(next)
      ? next
      : {
          ...next,
          query: "",
          filter: "all",
          pathFilter: "",
          changeFilter: "",
          feedbackOnly: false,
        };
  }

  function reduceReview(state: ReviewState, action: ReviewAction): ReviewState {
    switch (action.type) {
      case "facets":
        return { ...state, ...action, revisit: true };
      case "defer":
        if (!sectionById[action.id]) return state;
        return {
          ...state,
          reviewed: state.reviewed.filter((id) => id !== action.id),
          deferred: [...new Set([...(state.deferred || []), action.id])],
          deferNotes: { ...state.deferNotes, [action.id]: action.note ?? "" },
          revisit: false,
        };
      case "group":
        if (!groupById[action.id]) return state;
        return {
          ...state,
          view: "behavior",
          groupId: action.id,
          activeId: groupById[action.id].sections[0],
          query: "",
          filter: "all",
          revisit: getReviewStatus(state) === "complete",
        };
      case "section": {
        const section = sectionById[action.id];
        if (!section) return state;
        return {
          ...state,
          activeId: section.id,
          groupId: groupById[state.groupId || ""]?.sections.includes(section.id)
            ? state.groupId
            : section.group || state.groupId,
        };
      }
      case "view":
        if (
          !["all", "ungrouped", "behavior", "deferred", "since"].includes(
            action.view,
          )
        )
          return state;
        const visible =
          action.view === "ungrouped"
            ? sections.filter((s) => !s.group)
            : sections;
        return {
          ...state,
          view: action.view,
          query: "",
          activeId: visible[0]?.id || null,
          revisit: getReviewStatus(state) === "complete",
        };
      case "set-reviewed": {
        if (!sectionById[action.id]) return state;
        const reviewed = action.reviewed;
        if (
          state.reviewed.includes(action.id) === reviewed &&
          !state.deferred?.includes(action.id)
        )
          return state;
        const deferNotes = { ...state.deferNotes };
        delete deferNotes[action.id];
        return {
          ...state,
          deferNotes,
          deferred: (state.deferred || []).filter((id) => id !== action.id),
          reviewed: reviewed
            ? [...state.reviewed, action.id]
            : state.reviewed.filter((id) => id !== action.id),
          revisit: false,
        };
      }
      case "note":
        if (!sectionById[action.id]) return state;
        return {
          ...state,
          notes: {
            ...state.notes,
            [action.id]: String(action.text).slice(0, 2000),
          },
        };
      case "check": {
        const section = sectionById[action.id];
        if (
          !section ||
          !Number.isInteger(action.index) ||
          action.index < 0 ||
          action.index >= section.checklist.length
        )
          return state;
        const previous = state.checks[action.id] || [];
        return {
          ...state,
          checks: {
            ...state.checks,
            [action.id]: previous.includes(action.index)
              ? previous.filter((index) => index !== action.index)
              : [...previous, action.index],
          },
        };
      }
      case "next":
      case "previous": {
        const order = navigationOrder(state);
        const index = order.indexOf(state.activeId || "");
        const id = order[index + (action.type === "next" ? 1 : -1)];
        if (!id) return state;
        return {
          ...state,
          activeId: id,
          groupId: sectionById[id].group || state.groupId,
        };
      }
      case "search":
        return { ...state, query: action.query, revisit: true };
      case "filter":
        return ["all", "reviewed", "unreviewed", "deferred"].includes(
          action.filter,
        )
          ? { ...state, filter: action.filter, revisit: true }
          : state;
      default:
        return state;
    }
  }

  function getReviewStatus(state: ReviewState): ReviewStatus {
    const progress = getProgress(state);
    return !progress.total
      ? "clean"
      : progress.reviewed === progress.total
        ? "complete"
        : "reviewing";
  }
  return {
    dataset: { ...dataset, groups, sections },
    groups,
    sections,
    groupById,
    sectionById,
    guidedOrder,
    navigationOrder,
    advance,
    createReview,
    reduceReview,
    getProgress,
    getVisibleSections,
    getActiveSection,
    getReviewStatus,
  };
}
