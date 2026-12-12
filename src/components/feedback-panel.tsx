import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { MAX_COMMENT_LENGTH, MAX_GENERAL_LENGTH } from "../../shared/prompt.js";
import type { ReviewController } from "../hooks/use-review";
import type { FeedbackController } from "../hooks/use-feedback";
import {
  captureSection,
  feedbackStatus,
  intentLabels,
  sectionReference,
} from "../feedback";
import type {
  DiffSection,
  FeedbackComment,
  FeedbackIntent,
  Workspace,
} from "../types";
import { Icon } from "../icons";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

export function LegacyDrafts({ feedback }: { feedback: FeedbackController }) {
  if (!feedback.legacy) return null;
  return (
    <div className="feedback-warning">
      <p role="alert">{feedback.legacy.message}</p>
      <details>
        <summary>Show original drafts</summary>
        <Textarea
          readOnly
          rows={5}
          aria-label="Original drafts"
          value={feedback.legacy.raw}
        />
      </details>
    </div>
  );
}

export function CommentEditor({
  comment,
  feedback,
  workspace,
  active,
  inputRef,
  onReopen,
}: {
  comment: FeedbackComment;
  feedback: FeedbackController;
  workspace: Workspace;
  active?: DiffSection;
  inputRef?: Ref<HTMLTextAreaElement>;
  onReopen?: () => void;
}) {
  const id = useId();
  const status = feedbackStatus(comment, workspace);
  const overLimit = comment.text.length > MAX_COMMENT_LENGTH;
  function edit(patch: Parameters<FeedbackController["update"]>[1]) {
    if (comment.status && comment.status !== "open") onReopen?.();
    feedback.update(comment.id, patch);
  }
  return (
    <article
      className="feedback-comment"
      aria-label={`${intentLabels[comment.intent]} comment`}
    >
      <div className="comment-heading">
        <label className="sr-only" htmlFor={`${id}-intent`}>
          Comment intent
        </label>
        <select
          id={`${id}-intent`}
          className={`intent-select intent-${comment.intent}`}
          value={comment.intent}
          onChange={(event) =>
            edit({
              intent: event.target.value as FeedbackIntent,
            })
          }
        >
          {Object.entries(intentLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="Comment status"
          value={comment.status || "open"}
          onChange={(event) =>
            feedback.update(comment.id, {
              status: event.target.value as "open" | "addressed" | "resolved",
            })
          }
        >
          <option value="open">Open</option>
          <option value="addressed">Addressed</option>
          <option value="resolved">Resolved</option>
        </select>
        <span className="comment-scope">
          {comment.anchor
            ? "Lines"
            : comment.section
              ? "Section"
              : "Whole file"}
        </span>
        <Button
          variant="ghost"
          aria-label="Delete comment"
          title="Delete comment"
          onClick={() => feedback.remove(comment.id)}
        >
          <Icon name="trash" />
        </Button>
      </div>
      {comment.anchor && status === "current" && (
        <Button
          variant="link"
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent("ordiff:reveal-anchor", {
                detail: comment.anchor,
              }),
            )
          }
        >
          View referenced code
        </Button>
      )}
      {comment.anchor && (
        <details className="comment-reference" open>
          <summary>
            Captured {comment.anchor.side} L{comment.anchor.startLine}–
            {comment.anchor.endLine}
          </summary>
          <pre>{comment.anchor.quote}</pre>
        </details>
      )}
      {workspace.cycle?.reports
        .filter((r) => r.commentId === comment.id)
        .map((r) => (
          <p key={r.id} className="field-hint">
            Agent: {r.explanation}
            {r.commentRevision !== comment.revision
              ? " · Earlier comment revision"
              : ""}
          </p>
        ))}
      {comment.section && (
        <div className="comment-reference">
          <span>{comment.section.hunk}</span>
          <span>{sectionReference(comment.section)}</span>
        </div>
      )}
      {status !== "current" && (
        <div className="feedback-warning">
          <span>
            <Icon name="status" />
            Reference needs rechecking
          </span>
          <p>
            {status === "missing-file"
              ? "This file is no longer in the current diff."
              : "This section changed or is no longer in the current diff."}{" "}
            Your feedback is kept.
          </p>
          {comment.section && (
            <div className="reanchor-actions">
              {active?.path === comment.path && (
                <Button
                  variant="link"
                  onClick={() =>
                    edit({
                      section: captureSection(active, workspace.version),
                      anchor: undefined,
                    })
                  }
                >
                  Reassign to current section
                </Button>
              )}
              <Button
                variant="link"
                onClick={() =>
                  edit({
                    section: undefined,
                    anchor: undefined,
                  })
                }
              >
                Make file comment
              </Button>
            </div>
          )}
        </div>
      )}
      <label className="sr-only" htmlFor={`${id}-text`}>
        Comment text
      </label>
      <Textarea
        ref={inputRef}
        id={`${id}-text`}
        value={comment.text}
        aria-describedby={overLimit ? `${id}-limit` : undefined}
        rows={3}
        placeholder={
          comment.intent === "keep"
            ? "What works well and should stay?"
            : comment.intent === "note"
              ? "Context for your agent…"
              : "What would you like to change?"
        }
        onBlur={() => void feedback.flush()}
        onChange={(event) => edit({ text: event.target.value })}
      />
      {overLimit && (
        <p className="field-hint" id={`${id}-limit`} role="status">
          Shorten this comment to {MAX_COMMENT_LENGTH.toLocaleString("en-US")}{" "}
          characters before saving edits.
        </p>
      )}
    </article>
  );
}

export function GeneralInstructions({
  feedback,
  id,
  inputRef,
  children,
}: {
  feedback: FeedbackController;
  id: string;
  inputRef?: Ref<HTMLTextAreaElement>;
  children?: ReactNode;
}) {
  const atLimit = feedback.state.general.length >= MAX_GENERAL_LENGTH;
  return (
    <div className="general-instructions">
      <div className={children ? "prompt-section-heading" : "sr-only"}>
        <label htmlFor={id}>General instructions</label>
        {children}
      </div>
      <Textarea
        ref={inputRef}
        id={id}
        value={feedback.state.general}
        maxLength={MAX_GENERAL_LENGTH}
        aria-describedby={atLimit ? `${id}-limit` : undefined}
        rows={6}
        placeholder="What should your agent do across the whole review?"
        onBlur={() => void feedback.flush()}
        onChange={(event) => feedback.setGeneral(event.target.value)}
      />
      {atLimit && (
        <p id={`${id}-limit`} role="status">
          {feedback.state.general.length === MAX_GENERAL_LENGTH
            ? `You've reached the ${MAX_GENERAL_LENGTH.toLocaleString("en-US")}-character limit.`
            : `Shorten these instructions to ${MAX_GENERAL_LENGTH.toLocaleString("en-US")} characters before saving edits.`}
        </p>
      )}
    </div>
  );
}

export function FeedbackPanel({
  review,
  tab,
  setTab,
  close,
  addComment,
  focusId,
  buildPrompt,
}: {
  review: ReviewController;
  tab: "file" | "general";
  setTab: (tab: "file" | "general") => void;
  close: () => void;
  addComment: (scope: "file" | "section") => void;
  focusId: string | null;
  buildPrompt: () => void;
}) {
  const { feedback, workspace, model, state } = review;
  const id = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [filter, setFilter] = useState({ value: "all", focusId });
  // Adding a comment from the diff starts a new editor, regardless of filter.
  const statusFilter = filter.focusId === focusId ? filter.value : "all";
  function setStatusFilter(value: string) {
    setFilter({ value, focusId });
  }
  useEffect(() => {
    inputRef.current?.focus();
  }, [focusId]);
  const [commentLimit, setCommentLimit] = useState(100);
  const active = model.getActiveSection(state);
  const fileComments = feedback.state.comments.filter(
    (comment) => comment.path === active?.path,
  );
  const comments =
    statusFilter === "all"
      ? fileComments
      : fileComments.filter(
          (comment) => (comment.status || "open") === statusFilter,
        );
  const visibleComments = comments.slice(0, commentLimit);
  if (focusId && comments.length > commentLimit) {
    const focused = comments.find((comment) => comment.id === focusId);
    if (focused && !visibleComments.includes(focused))
      visibleComments.push(focused);
  }
  if (!workspace) return null;
  return (
    <div className="feedback-panel">
      <header className="feedback-panel-header">
        <h2>Your feedback</h2>
        <Button variant="ghost" aria-label="Close feedback" onClick={close}>
          <Icon name="close" />
        </Button>
      </header>
      <LegacyDrafts feedback={feedback} />
      {feedback.conflict && (
        <div className="cycle-save">
          <span role="alert">{feedback.saveStatus}</span>
          <Button variant="link" onClick={() => void feedback.flush()}>
            Retry
          </Button>
          <Button variant="link" onClick={feedback.useLatest}>
            Use latest
          </Button>
          <Button variant="link" onClick={feedback.saveAsCopies}>
            Save as new comments
          </Button>
        </div>
      )}
      <div className="feedback-tabs" role="tablist" aria-label="Feedback scope">
        {(["file", "general"] as const).map((value) => (
          <Button
            variant="unstyled"
            key={value}
            role="tab"
            id={`${id}-${value}`}
            aria-selected={tab === value}
            aria-controls={`${id}-panel`}
            tabIndex={tab === value ? 0 : -1}
            onClick={() => setTab(value)}
            onKeyDown={(event) => {
              if (
                !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
              )
                return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? "file"
                  : event.key === "End"
                    ? "general"
                    : tab === "file"
                      ? "general"
                      : "file";
              setTab(next);
              document.getElementById(`${id}-${next}`)?.focus();
            }}
          >
            {value === "file" ? "This file" : "General instructions"}
          </Button>
        ))}
      </div>
      <div
        className="feedback-panel-body"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${tab}`}
      >
        {tab === "general" ? (
          <GeneralInstructions feedback={feedback} id={`${id}-general-text`} />
        ) : active ? (
          <>
            <p className="feedback-file-path">
              <Icon name="file" />
              <span>{active.path}</span>
            </p>
            <div className="feedback-add-actions">
              <Button variant="secondary" onClick={() => addComment("file")}>
                <Icon name="plus" />
                Whole-file comment
              </Button>
              <Button variant="secondary" onClick={() => addComment("section")}>
                <Icon name="plus" />
                Section comment
              </Button>
            </div>
            {!!fileComments.length && (
              <div className="feedback-list-heading">
                <h3>
                  Comments{" "}
                  <span className="feedback-count">{comments.length}</span>
                </h3>
                <select
                  aria-label="Feedback status"
                  value={statusFilter}
                  onChange={(event) => setStatusFilter(event.target.value)}
                >
                  <option value="all">All statuses</option>
                  <option value="open">Open</option>
                  <option value="addressed">Addressed — verify</option>
                  <option value="resolved">Resolved</option>
                </select>
              </div>
            )}
            {!fileComments.length ? (
              <div className="feedback-empty">
                <Icon name="comment" />
                <h3>No comments on this file</h3>
                <p>
                  Add a comment above or select line numbers in the diff to
                  reference specific code.
                </p>
              </div>
            ) : (
              !comments.length && (
                <div className="feedback-empty">
                  <h3>No matching comments</h3>
                  <Button variant="link" onClick={() => setStatusFilter("all")}>
                    Show all comments
                  </Button>
                </div>
              )
            )}
            {visibleComments.map((comment) => (
              <CommentEditor
                key={comment.id}
                comment={comment}
                feedback={feedback}
                workspace={workspace}
                active={active}
                inputRef={comment.id === focusId ? inputRef : undefined}
                onReopen={() => setStatusFilter("all")}
              />
            ))}
            {comments.length > visibleComments.length && (
              <Button
                variant="link"
                onClick={() => setCommentLimit(commentLimit + 100)}
              >
                Show more comments
              </Button>
            )}
          </>
        ) : (
          <div className="feedback-empty">
            <Icon name="note" />
            <h3>No file selected</h3>
            <Button variant="link" onClick={() => setTab("general")}>
              Add general instructions
            </Button>
          </div>
        )}
      </div>
      <footer className="feedback-panel-footer">
        {!feedback.conflict && (
          <span role="status">
            {feedback.storageAvailable
              ? workspace.cycle
                ? feedback.saveStatus
                : "Autosaved in this browser"
              : "Available for this session only"}
          </span>
        )}
        <Button onClick={buildPrompt}>
          Build prompt
          <Icon name="arrow" />
        </Button>
      </footer>
    </div>
  );
}
