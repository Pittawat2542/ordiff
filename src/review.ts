import type {
  ReviewAction,
  ReviewDataset,
  ReviewSection,
  ReviewState,
  ReviewStatus,
  Workspace,
} from "./types";

const views = ["behavior", "all", "ungrouped", "deferred", "since"];
const positionsOf = (ids: string[]) => new Map(ids.map((id, i) => [id, i]));
export const clearFilters = {
  query: "", filter: "all", pathFilter: "", changeFilter: "", feedbackOnly: false,
} as const;

function indexReview({ groups = [], sections: source = [] }: ReviewDataset) {
  const firstGroup = new Map<string, string>();
  for (const group of groups)
    for (const id of group.sections)
      if (!firstGroup.has(id)) firstGroup.set(id, group.id);
  const sections: ReviewSection[] = source.map((section) => ({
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
  const ungrouped = sections.filter(s => !s.group);
  return {
    source, groups, sections, sectionById, groupById, guidedOrder, ungrouped,
    guidedPositions: positionsOf(guidedOrder),
    reviewOrder: [...new Set([...guidedOrder, ...ungrouped.map(s => s.id)])],
    searchable: new Map<string, string>(),
  };
}

export function createReviewModel(
  dataset: ReviewDataset,
  previous?: ReturnType<typeof indexReview>,
) {
  // A cycle update can replace feedback or decisions without changing the
  // immutable source or plan. Only those two inputs affect the search index.
  const index = previous && previous.source === dataset.sections &&
    (previous.groups === dataset.groups ||
      JSON.stringify(previous.groups) === JSON.stringify(dataset.groups))
    ? previous : indexReview(dataset);
  const { groups, sections, sectionById, groupById, guidedOrder, reviewOrder,
    ungrouped, searchable } = index;
  const cycle = (dataset as Workspace).cycle;
  let reviewedIds: string[] | undefined;
  let done: Set<string>;
  const progress = new Map<string | null, {reviewed: number; total: number; percent: number}>();

  function reviewedSet(state: ReviewState): ReadonlySet<string> {
    if (reviewedIds !== state.reviewed) {
      reviewedIds = state.reviewed;
      done = new Set(reviewedIds);
      progress.clear();
    }
    return done;
  }

  function createReview(saved?: unknown): ReviewState {
    const candidate =
      saved && typeof saved === "object" ? (saved as Partial<ReviewState>) : {};
    const source = candidate.version === dataset.version ? candidate : {};
    const done = new Set(Array.isArray(source.reviewed)
      ? source.reviewed.filter(id => Object.hasOwn(sectionById, id)) : []);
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
      views.includes(source.view) &&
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
      version: dataset.version,
      view,
      groupId,
      activeId,
      reviewed: [...done],
      deferred: (Array.isArray(source.deferred) ? source.deferred : []).filter(
        (id) => sectionById[id] && !done.has(id),
      ),
      notes,
      deferNotes,
      checks,
      theme: candidate.theme === "dark" ? "dark" : "light",
      ...clearFilters,
      revisit: false,
    };
  }

  function getProgress(state: ReviewState, groupId: string | null = null) {
    const done = reviewedSet(state);
    const cached = progress.get(groupId);
    if (cached) return cached;
    const ids = groupId && groupById[groupId]
      ? new Set(groupById[groupId].sections) : reviewOrder;
    let reviewed = 0;
    for (const id of ids) if (done.has(id)) reviewed++;
    const total = ids instanceof Set ? ids.size : ids.length;
    const value = { reviewed, total, percent: total ? Math.round(reviewed / total * 100) : 0 };
    progress.set(groupId, value);
    return value;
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

  function filterSections(state: ReviewState) {
    const query = state.query.trim().toLowerCase();
    let visible = sections;
    if (query) visible = sections.filter(s => searchText(s).includes(query));
    else if (state.view === "ungrouped") visible = ungrouped;
    else if (state.view === "behavior")
      visible = (groupById[state.groupId || ""]?.sections || [])
        .map(id => sectionById[id]).filter(Boolean);

    if (state.filter === "reviewed" || state.filter === "unreviewed") {
      const done = reviewedSet(state);
      visible = visible.filter(s => done.has(s.id) === (state.filter === "reviewed"));
    }
    if (state.view === "deferred" || state.filter === "deferred") {
      const deferred = new Set(state.deferred);
      visible = visible.filter(s => deferred.has(s.id));
    }
    if (state.pathFilter) visible = visible.filter(s => s.path === state.pathFilter);
    const change = (s: ReviewSection) => cycle?.changes.matches[s.id]?.kind || "added";
    if (state.changeFilter) visible = visible.filter(s => change(s) === state.changeFilter);
    if (state.feedbackOnly) {
      const paths = new Set(cycle?.feedback.comments
        .filter(c => c.status !== "resolved" && c.text.trim()).map(c => c.path));
      visible = visible.filter(s => paths.has(s.path));
    }
    if (state.view === "since")
      visible = [...visible].sort((a, b) =>
        Number(change(a) === "unchanged") - Number(change(b) === "unchanged"));
    return visible;
  }

  // Selection and notes do not affect which rows belong to the current view.
  function indexView(state: ReviewState) {
    const visible = filterSections(state);
    const ids = visible.map(s => s.id);
    const order = state.view === "behavior" && !state.query.trim() && state.filter === "all" &&
      !state.pathFilter && !state.changeFilter && !state.feedbackOnly ? guidedOrder : ids;
    return { state, visible, order, positions: positionsOf(ids) };
  }

  const filters = ["view", "groupId", "query", "filter", "pathFilter",
    "changeFilter", "feedbackOnly", "reviewed", "deferred"] as const;
  let cachedView: ReturnType<typeof indexView> | undefined;
  function viewFor(state: ReviewState) {
    const cached = cachedView;
    if (cached && (cached.state === state || filters.every(key => cached.state[key] === state[key])))
      return cached;
    cachedView = indexView(state);
    return cachedView;
  }

  function getActiveSection(state: ReviewState) {
    const { visible, positions } = viewFor(state);
    return visible[positions.get(state.activeId || "") ?? -1];
  }

  function navigation(state: ReviewState) {
    const { order, positions } = viewFor(state);
    const id = state.activeId || "";
    const localIndex = positions.get(id) ?? -1;
    return { order, localIndex, index: order === guidedOrder ? index.guidedPositions.get(id) ?? -1 : localIndex };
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
          ...clearFilters,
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
        if (!views.includes(action.view)) return state;
        const visible = action.view === "ungrouped" ? ungrouped : sections;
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
        const { order, index } = navigation(state);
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
    index,
    ungrouped,
    reviewedSet,
    navigation,
    navigationOrder: (state: ReviewState) => navigation(state).order,
    advance,
    createReview,
    reduceReview,
    getProgress,
    getVisibleSections: (state: ReviewState) => viewFor(state).visible,
    getActiveSection,
    getReviewStatus,
  };
}
