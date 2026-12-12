import { sectionLocation } from "../lib/diff";
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { Icon } from "../icons";
import type { ReviewController } from "../hooks/use-review";
import type { ReviewAction, ReviewFilter, ReviewSection } from "../types";
import { Button } from "./ui/button";
import { CycleToolbar } from "./cycle-toolbar";
import { Brand } from "./brand";
import { Input } from "./ui/input";

export function Sidebar({
  review,
  searchRef,
  navigate,
  openMcp,
  openSummary,
  closeNavigation,
  visible: navigationVisible,
}: {
  review: ReviewController;
  searchRef: RefObject<HTMLInputElement | null>;
  navigate: (action: ReviewAction) => void;
  openMcp: () => void;
  openSummary: () => void;
  closeNavigation: () => void;
  visible: boolean;
}) {
  const { workspace, mode, model, state } = review;
  const listRef = useRef<HTMLDivElement>(null);
  const progress = model.getProgress(state);
  const visible = model.getVisibleSections(state);
  const searching = !!state.query.trim();
  const guided = state.view === "behavior" && !searching;
  const hasGroups = model.groups.length > 0;
  const filterCount = [
    state.pathFilter,
    state.changeFilter,
    state.feedbackOnly,
  ].filter(Boolean).length;
  const reviewed = new Set(state.reviewed);
  const deferred = new Set(state.deferred);
  const ungrouped = model.sections.filter((section) => !section.group);
  const remaining = ungrouped.filter(
    (section) => !reviewed.has(section.id),
  ).length;
  const files = useMemo(
    () => [...new Set(model.sections.map((s) => s.path))],
    [model.sections],
  );
  const comments = useMemo(() => {
    const byFile = new Map<string, number>();
    const bySection = new Map<string, number>();
    for (const c of review.feedback.state.comments) {
      if (!c.text.trim()) continue;
      const counts = c.section ? bySection : byFile;
      const key = c.section?.id || c.path;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return { byFile, bySection };
  }, [review.feedback.state.comments]);
  useEffect(() => {
    if (!navigationVisible) return;
    const frame = requestAnimationFrame(() => {
      listRef.current
        ?.querySelector('[aria-current="true"]')
        ?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    state.activeId,
    state.view,
    state.query,
    state.filter,
    navigationVisible,
  ]);

  function sectionLink(section: ReviewSection) {
    return (
      <SectionLink
        key={section.id}
        section={section}
        selected={section.id === state.activeId}
        reviewed={reviewed.has(section.id)}
        deferred={deferred.has(section.id)}
        commentCount={
          (comments.byFile.get(section.path) || 0) +
          (comments.bySection.get(section.id) || 0)
        }
        onSelect={() => navigate({ type: "section", id: section.id })}
      />
    );
  }
  return (
    <aside
      id="review-sidebar"
      className="sidebar"
      aria-label="Review navigation"
      aria-hidden={!navigationVisible}
      inert={!navigationVisible}
    >
      <div className="brand-row">
        <Brand wordmark />
        <Button
          variant="ghost"
          className="mobile-only"
          aria-label="Close navigation"
          onClick={closeNavigation}
        >
          <Icon name="close" />
        </Button>
      </div>
      <div className="search-wrap">
        <Icon name="search" />
        <Input
          ref={searchRef}
          name="changes"
          spellCheck={false}
          type="search"
          aria-label="Search all changes"
          placeholder="Find a change…"
          autoComplete="off"
          value={state.query}
          onChange={(event) =>
            review.dispatch({ type: "search", query: event.target.value })
          }
        />
        {searching ? (
          <Button
            variant="ghost"
            aria-label="Clear search"
            onClick={() => review.dispatch({ type: "search", query: "" })}
          >
            <Icon name="close" />
          </Button>
        ) : (
          <kbd aria-hidden="true">⌘ K</kbd>
        )}
      </div>
      <nav className="scope-navigation" aria-label="Review scope">
        {hasGroups && (
          <Button
            variant="unstyled"
            className={`plain-nav ${guided ? "selected" : ""}`}
            aria-current={guided ? "page" : undefined}
            onClick={() =>
              navigate({
                type: "group",
                id: state.groupId || model.groups[0].id,
              })
            }
          >
            <Icon name="branch" />
            <span>Behaviors</span>
            <span className="nav-count">{model.groups.length}</span>
          </Button>
        )}
        <Button
          variant="unstyled"
          className={`plain-nav ${state.view === "all" && !searching ? "selected" : ""}`}
          aria-current={state.view === "all" && !searching ? "page" : undefined}
          onClick={() => navigate({ type: "view", view: "all" })}
        >
          <Icon name="files" />
          <span>All changes</span>
          <span className="nav-count">{model.sections.length}</span>
        </Button>
        {hasGroups && ungrouped.length > 0 && (
          <Button
            variant="unstyled"
            className={`plain-nav ${state.view === "ungrouped" && !searching ? "selected" : ""}`}
            aria-current={
              state.view === "ungrouped" && !searching ? "page" : undefined
            }
            onClick={() => navigate({ type: "view", view: "ungrouped" })}
          >
            <Icon name="ungrouped" />
            <span>Ungrouped changes</span>
            <span className="nav-count" title={`${remaining} need review`}>
              {ungrouped.length}
            </span>
          </Button>
        )}
        <Button
          variant="unstyled"
          className={`plain-nav ${state.view === "deferred" ? "selected" : ""}`}
          aria-current={state.view === "deferred" ? "page" : undefined}
          onClick={() => navigate({ type: "view", view: "deferred" })}
        >
          <Icon name="clock" />
          <span>Needs another look</span>
          <span className="nav-count">{state.deferred?.length || 0}</span>
        </Button>
        {workspace?.cycle?.history.length &&
        workspace.cycle.history.length > 1 ? (
          <Button
            variant="unstyled"
            className={`plain-nav ${state.view === "since" ? "selected" : ""}`}
            aria-current={state.view === "since" ? "page" : undefined}
            onClick={() => navigate({ type: "view", view: "since" })}
          >
            <Icon name="retry" />
            <span>Since previous pass</span>
          </Button>
        ) : null}
      </nav>
      <details className="cycle-filters">
        <summary>
          <Icon name="sliders" />
          <span>Filter changes</span>
          {filterCount > 0 && (
            <span className="filter-count">{filterCount}</span>
          )}
          <Icon name="down" />
        </summary>
        <label>
          File
          <select
            value={state.pathFilter || ""}
            onChange={(e) =>
              review.dispatch({ type: "facets", pathFilter: e.target.value })
            }
          >
            <option value="">All files</option>
            {files.map((path) => (
              <option key={path}>{path}</option>
            ))}
          </select>
        </label>
        {workspace?.cycle && workspace.cycle.history.length > 1 && (
          <label>
            Changed since previous pass
            <select
              value={state.changeFilter || ""}
              onChange={(e) =>
                review.dispatch({
                  type: "facets",
                  changeFilter: e.target.value,
                })
              }
            >
              <option value="">All changes</option>
              <option value="added">Added</option>
              <option value="modified">Modified</option>
              <option value="unchanged">Unchanged</option>
            </select>
          </label>
        )}
        {workspace?.cycle && (
          <label className="feedback-filter">
            <input
              type="checkbox"
              checked={!!state.feedbackOnly}
              onChange={(e) =>
                review.dispatch({
                  type: "facets",
                  feedbackOnly: e.target.checked,
                })
              }
            />{" "}
            Has unresolved feedback
          </label>
        )}
        <Button variant="link" onClick={review.clearFilters}>
          Reset filters
        </Button>
      </details>
      <div className="navigation-heading">
        <span>
          {searching
            ? "Search results"
            : guided
              ? "Review path"
              : "Changed sections"}
        </span>
        {!guided && <span aria-live="polite">{visible.length}</span>}
      </div>
      {!guided && model.sections.length > 0 && (
        <label className="status-filter">
          <span>Status</span>
          <select
            aria-label="Filter review status"
            value={state.filter}
            onChange={(event) =>
              review.dispatch({
                type: "filter",
                filter: event.target.value as ReviewFilter,
              })
            }
          >
            <option value="all">Any status</option>
            <option value="deferred">Needs another look</option>
            <option value="unreviewed">Needs review</option>
            <option value="reviewed">Reviewed</option>
          </select>
        </label>
      )}
      <div className="navigation-scroll" ref={listRef}>
        {guided ? (
          <nav className="behavior-list" aria-label="Behaviors">
            {model.groups.map((group, index) => {
              const selected = state.groupId === group.id;
              const p = model.getProgress(state, group.id);
              return (
                <div className="behavior-group" key={group.id}>
                  <Button
                    variant="unstyled"
                    className={`behavior-link ${selected ? "selected" : ""}`}
                    aria-expanded={selected}
                    aria-controls={selected ? `group-${group.id}` : undefined}
                    onClick={() => navigate({ type: "group", id: group.id })}
                  >
                    <span className="behavior-number">
                      {p.percent === 100 ? (
                        <Icon name="check" />
                      ) : (
                        String(index + 1).padStart(2, "0")
                      )}
                    </span>
                    <span className="behavior-link-copy">
                      <strong>{group.short || group.title}</strong>
                      <span>
                        {p.reviewed} / {p.total} reviewed
                      </span>
                    </span>
                    <Icon name="chevron" />
                  </Button>
                  {selected && (
                    <nav
                      className="group-sections"
                      id={`group-${group.id}`}
                      aria-label="Steps in this behavior"
                    >
                      {visible.map(sectionLink)}
                    </nav>
                  )}
                </div>
              );
            })}
          </nav>
        ) : (
          <nav className="section-list" aria-label="Changed sections">
            {visible.map(sectionLink)}
          </nav>
        )}
        {!visible.length && (
          <p className="navigation-empty">
            {searching
              ? "No matching sections."
              : model.sections.length
                ? "Nothing in this view."
                : "No pending changes."}
          </p>
        )}
      </div>
      {mode === "demo" && <CycleToolbar review={review} />}
      {!hasGroups && model.sections.length > 0 && (
        <Button className="no-path" variant="unstyled" onClick={openMcp}>
          <Icon name="sparkle" /> Connect your agent <Icon name="arrow" />
        </Button>
      )}
      <div className="sidebar-bottom">
        <Button
          variant="unstyled"
          className="simple-progress"
          aria-label={`Review progress ${progress.reviewed} / ${progress.total} sections reviewed`}
          onClick={openSummary}
        >
          <span>
            <strong>
              Review progress <Icon name="chevron" />
            </strong>
            <span>
              {progress.reviewed} / {progress.total}
            </span>
          </span>
          <span className="progress-track">
            <span style={{ width: `${progress.percent}%` }} />
          </span>
        </Button>
      </div>
    </aside>
  );
}

function SectionLink({
  section,
  selected,
  reviewed,
  deferred,
  onSelect,
  commentCount,
}: {
  section: ReviewSection;
  selected: boolean;
  reviewed: boolean;
  deferred: boolean;
  onSelect: () => void;
  commentCount: number;
}) {
  const split = section.path.lastIndexOf("/");
  const { name, range } = sectionLocation(section);
  const detail = name || (split < 0 ? section.language || section.role : section.path.slice(0, split));
  return (
    <Button
      variant="unstyled"
      className={`section-link ${selected ? "selected" : ""}`}
      aria-current={selected ? "true" : undefined}
      title={section.path}
      onClick={onSelect}
    >
      <span
        className={`section-list-icon ${reviewed ? "done" : deferred ? "deferred" : ""}`}
        aria-hidden="true"
      >
        {reviewed ? (
          <Icon name="check" />
        ) : deferred ? (
          <Icon name="clock" />
        ) : (
          <span className="pending-dot" />
        )}
      </span>
      <span className="section-copy">
        <strong>
          <span className="sr-only">{section.role}: {section.path}</span>
          <span aria-hidden="true">{section.path.slice(split + 1)}</span>
        </strong>
        <span className="section-meta">
          <span title={section.path}>{detail}</span>
          {range && <span className="section-range">L{range}</span>}
          {commentCount > 0 && (
            <span className="section-feedback-count">
              <Icon name="note" />
              {commentCount}
              <span className="sr-only">{commentCount === 1 ? "comment" : "comments"}</span>
            </span>
          )}
          <span className="sr-only">
            {reviewed ? "Reviewed" : deferred ? "Deferred" : "Needs review"}
          </span>
        </span>
      </span>
    </Button>
  );
}
