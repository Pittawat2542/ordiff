import { reviewScope } from "../lib/review-scope";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import { ReviewPath } from "./review-path";
import { DiffView } from "./lazy-diff-view";
import type { ReviewController } from "../hooks/use-review";
import type { ReviewAction, ReviewSection, FeedbackAnchor } from "../types";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

export function ReviewContent({
  review,
  detailsOpen,
  setDetailsOpen,
  expanded,
  toggleContext,
  openRepository,
  restart,
  addComment,
  buildPrompt,
  revealAnchor,
  onReveal,
}: {
  review: ReviewController;
  detailsOpen: boolean;
  setDetailsOpen: (value: boolean) => void;
  expanded: Set<string>;
  toggleContext: (id: string) => void;
  openRepository: () => void;
  restart: () => void;
  addComment: (scope: "file" | "section", anchor?: FeedbackAnchor) => void;
  buildPrompt: () => void;
  revealAnchor?: FeedbackAnchor | null;
  onReveal: () => void;
}) {
  const { workspace, model, state, mode } = review;
  const visible = model.getVisibleSections(state);
  const active = model.getActiveSection(state);
  const activeId = active?.id;
  const toggleActiveContext = useCallback(() => {
    if (activeId) toggleContext(activeId);
  }, [activeId, toggleContext]);
  const group = model.groupById[state.groupId || ""];
  const guided = state.view === "behavior" && !state.query.trim() && !!group;
  const status = model.getReviewStatus(state);
  const finished =
    status === "clean" || (status === "complete" && !state.revisit);
  const finishedHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (finished) finishedHeading.current?.focus();
  }, [finished]);
  if (!workspace) return null;
  if (finished) {
    const complete = status === "complete";
    const count = review.feedback.state.comments.filter(
      (c) => c.text.trim() && c.status !== "resolved",
    ).length;
    const hasFeedback = count > 0 || !!review.feedback.state.general.trim();
    const files = new Set(model.sections.map((section) => section.path)).size;
    return (
      <section className="finished-state">
        <span className="finished-emblem">
          <Icon name="check" />
        </span>
        {complete && <p className="eyebrow">REVIEW COMPLETE</p>}
        <h1 ref={finishedHeading} tabIndex={-1}>
          {complete ? "All changes reviewed." : "No changes to review."}
        </h1>
        <p>
          {complete
            ? `You reviewed ${model.sections.length} ${model.sections.length === 1 ? "section" : "sections"} across ${files} ${files === 1 ? "file" : "files"}.`
            : "Refresh after making changes or open another repository."}
        </p>
        {complete && hasFeedback && (
          <span className="completion-caption">
            {count
              ? `Include ${count} unresolved ${count === 1 ? "comment" : "comments"} in a prompt for your agent.`
              : "Turn your instructions into a prompt for your agent."}
          </span>
        )}
        <div className="finished-actions">
          {complete && hasFeedback && (
            <Button onClick={buildPrompt}>
              Build prompt
              <Icon name="arrow" />
            </Button>
          )}
          <Button
            variant={complete && hasFeedback ? "secondary" : "default"}
            onClick={() =>
              complete ? review.browse(true) : void review.refreshDiff()
            }
          >
            {complete ? "View reviewed changes" : "Refresh diff"}
            <Icon name={complete ? "arrow" : "retry"} />
          </Button>
          <Button
            variant="secondary"
            onClick={() =>
              complete ? void review.refreshDiff() : openRepository()
            }
          >
            {complete ? "Refresh diff" : "Open another repository"}
          </Button>
        </div>
        {complete && (
          <Button variant="link" onClick={restart}>
            Start this review again
          </Button>
        )}
      </section>
    );
  }
  const names = {
    all: "All changes",
    behavior: group?.title || "All changes",
    ungrouped: "Ungrouped changes",
    since: "Since previous pass",
    deferred: "Needs another look",
  };
  const query = state.query.trim();
  const title = query ? "Search changes" : names[state.view];
  const filters = [
    query && `“${query}”`,
    state.pathFilter,
    state.changeFilter && `Change: ${state.changeFilter}`,
    state.feedbackOnly && "Unresolved feedback",
    {
      all: "",
      reviewed: "Reviewed",
      unreviewed: "Needs review",
      deferred: "Needs another look",
    }[state.filter],
  ].filter(Boolean);
  const reason = active && state.deferNotes?.[active.id]?.trim();
  const emptyDeferred = state.view === "deferred" && !filters.length;
  const explanation =
    active && guided
      ? group.explanations?.[active.id] || active.explanation
      : "";
  return (
    <>
      <section className="content-header">
        <div className="content-title-row">
          <div className="review-heading-meta">
            <p className="eyebrow">
              {query
                ? "Search results"
                : guided
                  ? `Behavior ${model.groups.indexOf(group) + 1} of ${model.groups.length}`
                  : "Code review"}
            </p>
            <span className="scope-caption">
              {visible.length}{" "}
              {guided
                ? visible.length === 1
                  ? "step"
                  : "steps"
                : visible.length === 1
                  ? "section"
                  : "sections"}
            </span>
          </div>
          <h1>{title}</h1>
        </div>
        {guided && (
          <details
            className="agent-context"
            key={`${workspace.version}:${activeId}`}
          >
            <summary>
              <Icon name="sparkle" />
              <span>Explanation</span>
              <Icon name="down" />
            </summary>
            <div className="context-body">
              <span className="agent-badge">
                {mode === "demo" ? "Sample path" : "Agent-proposed"}
              </span>
              <p>{group.description}</p>
              {explanation && (
                <div className="step-explanation">
                  <strong>Why this section</strong>
                  <p>{explanation}</p>
                </div>
              )}
            </div>
          </details>
        )}
        {guided && active && visible.length > 1 && (
          <ReviewPath review={review} sections={visible} activeId={active.id} />
        )}
        {filters.length > 0 && (
          <div
            className="active-filters"
            role="group"
            aria-label="Active filters"
          >
            <Icon name="sliders" />
            {filters.map((filter, index) => (
              <span key={index}>{filter}</span>
            ))}
            <Button variant="link" onClick={review.clearFilters}>
              Clear filters
            </Button>
          </div>
        )}
      </section>
      {reason && (
        <div className="deferred-reason">
          <Icon name="clock" />
          <div>
            <strong>Reason to revisit</strong>
            <p>{reason}</p>
          </div>
        </div>
      )}
      {workspace.planStatus === "stale" && (
        <div className="plan-notice">
          <Icon name="sparkle" />
          <span>
            Needs updating · The diff changed. Organize behaviors or ask your
            agent for a new review path.
          </span>
        </div>
      )}
      {state.view === "since" && workspace.cycle?.changes.removed.length ? (
        <details className="plan-notice">
          <summary>
            {workspace.cycle.changes.removed.length} removed sections
          </summary>
          {workspace.cycle.changes.removed.map((s) => (
            <p key={s.id}>
              {s.path} · {s.symbol}
            </p>
          ))}
        </details>
      ) : null}
      {active &&
        workspace.cycle?.changes.matches[active.id]?.kind === "unchanged" &&
        workspace.cycle.previousDecisions[
          workspace.cycle.changes.matches[active.id].previousId
        ]?.status === "reviewed" && (
          <p className="plan-notice">
            Previously reviewed · Reconfirm for this pass
          </p>
        )}
      {active ? (
        <div className="active-change">
          <DiffView
            section={active}
            version={workspace.version}
            scope={reviewScope(workspace)}
            expanded={expanded.has(active.id)}
            onToggleContext={toggleActiveContext}
            onAddComment={addComment}
            query={state.query}
            comments={review.feedback.state.comments}
            revealAnchor={revealAnchor}
            onReveal={onReveal}
          />
          <ReviewNotes
            review={review}
            section={active}
            open={detailsOpen}
            setOpen={setDetailsOpen}
          />
        </div>
      ) : (
        <div className="empty-state">
          <Icon name={emptyDeferred ? "clock" : "search"} />
          <h2>
            {emptyDeferred
              ? "No deferred sections"
              : state.filter === "unreviewed" && !query
                ? "Nothing left in this view."
                : "No matching changes."}
          </h2>
          <p>
            {emptyDeferred
              ? "Use Defer & next to set a section aside and return to it here."
              : query
                ? "Try another filename or a line of code."
                : "Try a different file or review status."}
          </p>
          <Button variant="secondary" onClick={review.clearFilters}>
            Show all changes
          </Button>
        </div>
      )}
    </>
  );
}
function ReviewNotes({
  review,
  section,
  open,
  setOpen,
}: {
  review: ReviewController;
  section: ReviewSection;
  open: boolean;
  setOpen: (value: boolean) => void;
}) {
  const { state } = review;
  const checked = state.checks[section.id] || [];
  return (
    <details
      className="review-details"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <Icon name="note" />
        <span>
          {section.checklist.length ? "Notes & checklist" : "Review note"}
        </span>
        {section.checklist.length > 0 && (
          <span className="checklist-count">
            {checked.length} / {section.checklist.length}
          </span>
        )}
        {review.feedback.state.comments.some(
          (comment) =>
            comment.section?.id === section.id && comment.text.trim(),
        ) && <span className="note-dot" aria-label="Has a note" />}
        <Icon name="down" />
      </summary>
      <div className="details-body">
        {section.checklist.length > 0 && (
          <div className="detail-checklist">
            {section.checklist.map((label, index) => (
              <label className="checklist-item" key={`${section.id}-${index}`}>
                <input
                  type="checkbox"
                  checked={checked.includes(index)}
                  onChange={() =>
                    review.dispatch({ type: "check", id: section.id, index })
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        )}
        <div className="detail-note">
          <label htmlFor="review-note">Your note</label>
          <Textarea
            id="review-note"
            maxLength={2000}
            rows={3}
            aria-label="Review note"
            placeholder="Something to come back to…"
            value={
              review.feedback.state.comments.find(
                (comment) => comment.id === `legacy-${section.id}`,
              )?.text || ""
            }
            onChange={(event) => {
              review.feedback.setQuickNote(section, event.target.value);
            }}
          />
          <span className="note-save-label">
            {review.storageAvailable
              ? review.workspace?.cycle
                ? review.feedback.saveStatus
                : "Saved in this browser for the sample."
              : "Available for this session only."}
          </span>
        </div>
      </div>
    </details>
  );
}

export function ReviewFooter({
  review,
  deferTrigger,
  navigate,
  onContinue,
}: {
  review: ReviewController;
  deferTrigger: React.RefObject<HTMLButtonElement | null>;
  navigate: (action: ReviewAction) => void;
  onContinue: () => void;
}) {
  const [draftReason, setDraftReason] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const noteTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setDraftReason(null);
    setNoteOpen(false);
  }, [
    review.workspace?.comparisonId,
    review.workspace?.cycle?.pass.id,
    review.state.version,
    review.state.activeId,
  ]);
  const { model, state } = review;
  const status = model.getReviewStatus(state),
    visible = model.getVisibleSections(state);
  if (
    !review.workspace ||
    !visible.length ||
    status === "clean" ||
    (status === "complete" && !state.revisit)
  )
    return null;
  const section = model.getActiveSection(state);
  if (!section) return null;
  const deferNote = draftReason ?? state.deferNotes?.[section.id] ?? "";
  const guided =
    state.view === "behavior" && !state.query.trim() && !!model.groups.length;
  const order = model.navigationOrder(state);
  const index = order.indexOf(state.activeId || "");
  const localIndex = visible.findIndex(
    (section) => section.id === state.activeId,
  );
  const reviewed = state.reviewed.includes(section.id);
  return (
    <footer
      id="review-controls"
      tabIndex={-1}
      className="review-footer"
      aria-label="Review controls"
    >
      {noteOpen && (
        <Textarea
          id="defer-note"
          className="defer-field"
          aria-label="Reason to revisit"
          placeholder="What should you check when you come back?"
          autoFocus
          rows={2}
          value={deferNote}
          onChange={(e) => setDraftReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setNoteOpen(false);
              noteTrigger.current?.focus();
            }
          }}
          maxLength={2000}
        />
      )}
      <div className="footer-location">
        <span className={`review-state ${reviewed ? "is-reviewed" : ""}`}>
          {reviewed ? <Icon name="check" /> : <span className="pending-dot" />}
        </span>
        <span>
          <strong>
            {guided && <span className="location-detail">Step </span>}
            {localIndex + 1} of {visible.length}
            {!guided && (
              <span className="location-detail">
                {visible.length === 1 ? " section" : " sections"}
              </span>
            )}
          </strong>
          <span>
            {reviewed
              ? "Reviewed"
              : state.deferred?.includes(section.id)
                ? "Deferred"
                : "Needs review"}
          </span>
        </span>
        {reviewed && (
          <Button
            variant="link"
            className="unreview-button"
            aria-label="Mark unreviewed"
            onClick={() =>
              review.dispatch({
                type: "set-reviewed",
                id: section.id,
                reviewed: false,
              })
            }
          >
            <span className="location-detail">Mark unreviewed</span>
            <span className="compact-label">Unreview</span>
          </Button>
        )}
      </div>
      <div className="step-controls">
        <Button
          variant="ghost"
          aria-label="Previous step"
          title="Previous section (K)"
          disabled={index <= 0}
          onClick={() => navigate({ type: "previous" })}
        >
          <Icon name="left" />
        </Button>
        <Button
          variant="ghost"
          aria-label="Next step"
          title="Next section (J)"
          disabled={index >= order.length - 1}
          onClick={() => navigate({ type: "next" })}
        >
          <Icon name="chevron" />
        </Button>
      </div>
      <div className="defer-actions">
        <Button
          variant="link"
          ref={deferTrigger}
          aria-keyshortcuts="D"
          title="Defer and continue (D)"
          onClick={() => {
            review.deferAndContinue(deferNote);
            setDraftReason(null);
            setNoteOpen(false);
          }}
        >
          <span>
            Defer<span className="location-detail"> & next</span>
          </span>
          <kbd>D</kbd>
        </Button>
        <Button
          variant="ghost"
          ref={noteTrigger}
          title={deferNote ? "View or edit defer note" : "Defer note"}
          aria-expanded={noteOpen}
          aria-controls={noteOpen ? "defer-note" : undefined}
          className={deferNote ? "has-note" : ""}
          onClick={() => setNoteOpen((open) => !open)}
        >
          <Icon name="note" />
          <span className="sr-only">Defer note</span>
        </Button>
      </div>
      <Button className="review-primary" onClick={onContinue}>
        <Icon name={reviewed ? "arrow" : "check"} />
        <span>{reviewed ? "Continue" : "Mark reviewed & next"}</span>
        <kbd>R</kbd>
      </Button>
    </footer>
  );
}
