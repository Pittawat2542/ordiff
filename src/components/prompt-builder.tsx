import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReviewController } from "../hooks/use-review";
import { formatPrompt, publicationInput } from "../../shared/prompt.js";
import { feedbackStatus } from "../feedback";
import type { Workspace } from "../types";
import { Icon } from "../icons";
import { NativeDialog } from "./dialogs";
import {
  CommentEditor,
  GeneralInstructions,
  LegacyDrafts,
} from "./feedback-panel";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

// Retain the selection and exit animation, but skip building hidden previews.
export const PromptBuilder = memo(PromptDialog, (a, b) => !a.open && !b.open);

function PromptDialog({
  review,
  open,
  close,
}: {
  review: ReviewController;
  open: boolean;
  close: () => void;
}) {
  const { feedback, workspace, model, state } = review;
  const [paths, setPaths] = useState<Set<string> | null>(null);
  const [includeGeneral, setIncludeGeneral] = useState(true);
  const [includeResolved, setIncludeResolved] = useState(false);
  const [chosenBatch, setChosenBatch] = useState<string>();
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [expandedFiles, setExpandedFiles] = useState(new Set<string>());
  const [message, setMessage] = useState("");
  const [copyFailed, setCopyFailed] = useState<"prompt" | "instruction" | null>(
    null,
  );
  const generalRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLTextAreaElement>(null);
  const handoffRef = useRef<HTMLTextAreaElement>(null);
  const copySequence = useRef(0);
  const observed = useRef<Workspace | null>(null);
  const files = feedback.files.map((file) => ({
    ...file,
    checked: paths === null || paths.has(file.path),
    eligible: includeResolved
      ? file.comments
      : file.comments.filter((comment) => comment.status !== "resolved"),
  }));
  const hasFiles = files.length > 0;
  const selected = files
    .filter((file) => file.checked && file.eligible.length)
    .map(({ path, eligible }) => ({ path, comments: eligible }));
  const comments = selected.flatMap((file) => file.comments);
  const batches =
    workspace?.cycle?.batches.filter((b) => b.status === "published") ?? [];
  const batch = batches.find((b) => b.id === chosenBatch) ?? batches.at(-1);
  const handoff =
    batch && workspace
      ? `Use Ordiff get_feedback_batch with repositoryId "${workspace.repositoryId}", comparisonId "${workspace.comparisonId}", and batchId "${batch.id}". Inspect the captured references and current code, apply the requested changes, then use the same identifiers with report_feedback_outcomes. Leave resolution to me.`
      : "";
  const hasGeneral = includeGeneral && !!feedback.state.general.trim();
  const prompt =
    workspace && (selected.length || hasGeneral)
      ? formatPrompt(workspace, selected, hasGeneral ? feedback.state.general : "")
      : "";
  useLayoutEffect(() => {
    // An event can refresh an open preview just before the user clicks.
    // Compare both server snapshots with the current selection so changing
    // a checkbox, an excluded draft, or our own pending edits doesn't block.
    const previous = observed.current;
    observed.current = open && feedback.canPublish ? workspace : null;
    if (!previous?.cycle || !observed.current?.cycle || previous === workspace)
      return;
    function selectedRecords(w: Workspace) {
      const { pass, feedback } = w.cycle!;
      return JSON.stringify([
        w.version,
        pass.id,
        includeGeneral ? [feedback.revision, feedback.general] : null,
        feedback.comments.filter(
          (c) =>
            c.text.trim() &&
            (includeResolved || c.status !== "resolved") &&
            (!paths || paths.has(c.path)),
        ),
      ]);
    }
    if (selectedRecords(previous) !== selectedRecords(observed.current))
      setNeedsRefresh(true);
  }, [
    open,
    workspace,
    feedback.canPublish,
    paths,
    includeResolved,
    includeGeneral,
  ]);
  useEffect(() => {
    setMessage("");
  }, [prompt, open]);
  useEffect(() => {
    if (!handoff || (chosenBatch && chosenBatch !== batch?.id)) setMessage("");
    setCopyFailed(null);
    copySequence.current++;
  }, [prompt, open, handoff]);
  useLayoutEffect(() => {
    // Only on opening. Removing the last file should not move focus.
    if (open && !hasFiles) generalRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (handoff) handoffRef.current?.scrollIntoView({ block: "nearest" });
  }, [handoff]);
  if (!workspace) return null;
  function toggle(path: string) {
    const next = new Set(paths ?? files.map((file) => file.path));
    next.has(path) ? next.delete(path) : next.add(path);
    setPaths(next);
  }
  async function copy(target: "prompt" | "instruction") {
    const sequence = ++copySequence.current;
    try {
      await navigator.clipboard.writeText(
        target === "prompt" ? prompt : handoff,
      );
      if (sequence !== copySequence.current) return;
      const copied =
        target === "prompt" ? "Prompt copied." : "Instruction copied.";
      setMessage(sequence % 2 ? copied : copied + "\u00a0");
      setCopyFailed(null);
    } catch {
      if (sequence !== copySequence.current) return;
      setMessage("Couldn’t copy automatically.");
      setCopyFailed(target);
    }
  }
  async function publish() {
    if (!workspace?.cycle || publishing || needsRefresh || !feedback.canPublish)
      return;
    setPublishing(true);
    setCopyFailed(null);
    setMessage("");
    try {
      const input = await publicationInput(
        workspace,
        workspace.cycle,
        feedback.state,
        comments,
        includeGeneral,
        prompt,
      );
      const published = await review.cycleAction<{ id: string }>(
        "batch.publish",
        input,
      );
      setChosenBatch(published.id);
      setMessage("Batch published. Copy the instruction for your agent.");
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 409)
        setNeedsRefresh(true);
      setMessage(
        error instanceof Error ? error.message : "Couldn’t publish the batch.",
      );
    } finally {
      setPublishing(false);
    }
  }
  async function refreshPreview() {
    try {
      observed.current = null;
      await review.refreshFeedback();
      setNeedsRefresh(false);
      setMessage("Review the updated preview before publishing.");
      previewRef.current?.focus();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Couldn’t refresh feedback.",
      );
    }
  }
  function download() {
    try {
      const url = URL.createObjectURL(
        new Blob([prompt], { type: "text/markdown;charset=utf-8" }),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${workspace!.repo.name.replace(/[^a-zA-Z0-9_-]/g, "-")}-review-feedback.md`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("Markdown downloaded.");
    } catch {
      setMessage(
        "Couldn’t download. You can copy or select the prompt text instead.",
      );
    }
  }
  return (
    <NativeDialog
      open={open}
      onClose={close}
      titleId="prompt-builder-title"
      className="sheet-dialog prompt-builder"
      id="prompt-builder-dialog"
    >
      <header className="prompt-builder-header">
        <h2 id="prompt-builder-title">Build your next prompt</h2>
        <span className="prompt-repo">
          <Icon name="repo" />
          {workspace.repo.name}
        </span>
        <Button
          variant="ghost"
          aria-label="Close prompt builder"
          onClick={close}
        >
          <Icon name="close" />
        </Button>
      </header>
      <div className={`prompt-builder-body${hasFiles ? "" : " general-only"}`}>
        <section className="prompt-selection" aria-label="Feedback selection">
          <LegacyDrafts feedback={feedback} />
          {hasFiles && (
            <>
              <div className="prompt-section-heading">
                <h3>
                  File feedback{" "}
                  <span className="feedback-count">{files.length}</span>
                </h3>
                <div>
                  <Button variant="link" onClick={() => setPaths(null)}>
                    Select all
                  </Button>
                  <Button variant="link" onClick={() => setPaths(new Set())}>
                    Clear
                  </Button>
                </div>
              </div>
              {files.some((file) =>
                file.comments.some((comment) => comment.status === "resolved"),
              ) && (
                <label className="prompt-check">
                  <input
                    type="checkbox"
                    checked={includeResolved}
                    onChange={(e) => setIncludeResolved(e.target.checked)}
                  />
                  Include resolved feedback
                </label>
              )}
              <div className="prompt-files">
                {files.map((file) => (
                  <div
                    className={`prompt-file ${file.checked && file.eligible.length ? "is-selected" : ""}`}
                    key={file.path}
                  >
                    <label className="prompt-file-label">
                      <input
                        type="checkbox"
                        aria-label={`Include ${file.path}`}
                        checked={file.checked}
                        onChange={() => toggle(file.path)}
                      />
                      <span>{file.path}</span>
                      {!file.eligible.length ? (
                        <span className="prompt-resolved">Resolved only</span>
                      ) : (
                        <span className="feedback-count">
                          {file.eligible.length}
                        </span>
                      )}
                    </label>
                    {file.comments.some(
                      (comment) =>
                        feedbackStatus(comment, workspace) !== "current",
                    ) && (
                      <span className="prompt-stale-label">
                        <Icon name="status" />
                        References need rechecking
                      </span>
                    )}
                    <details
                      className="prompt-file-details"
                      open={expandedFiles.has(file.path)}
                    >
                      <summary
                        onClick={(event) => {
                          event.preventDefault();
                          setExpandedFiles((previous) => {
                            const next = new Set(previous);
                            if (next.has(file.path)) next.delete(file.path);
                            else next.add(file.path);
                            return next;
                          });
                        }}
                      >
                        Edit feedback
                      </summary>
                      <div>
                        {expandedFiles.has(file.path) &&
                          file.comments.map((comment) => (
                            <CommentEditor
                              key={comment.id}
                              comment={comment}
                              feedback={feedback}
                              workspace={workspace}
                              active={model.getActiveSection(state)}
                            />
                          ))}
                      </div>
                    </details>
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="prompt-general">
            <GeneralInstructions
              feedback={feedback}
              id="prompt-general-text"
              inputRef={generalRef}
            >
              <label className="prompt-check">
                <input
                  type="checkbox"
                  aria-label="Include general instructions"
                  checked={includeGeneral}
                  onChange={(event) => setIncludeGeneral(event.target.checked)}
                />
                Include
              </label>
            </GeneralInstructions>
            {!hasFiles && (
              <p className="prompt-hint">
                Add file comments in the diff to include code references.
              </p>
            )}
          </div>
        </section>
        <section className="prompt-output" aria-label="Generated prompt">
          <div className="prompt-section-heading">
            <h3>Prompt preview</h3>
            {selected.length ? (
              <span>
                {comments.length}{" "}
                {comments.length === 1 ? "comment" : "comments"} ·{" "}
                {selected.length} {selected.length === 1 ? "file" : "files"}
                {hasGeneral ? " + general" : ""}
              </span>
            ) : (
              hasGeneral && <span>General only</span>
            )}
          </div>
          <Textarea
            ref={previewRef}
            aria-label="Prompt preview"
            readOnly
            spellCheck={false}
            value={prompt}
            placeholder={
              hasFiles
                ? "Select file feedback or add general instructions to preview your prompt."
                : "Your prompt will appear here as you write instructions."
            }
          />
          {handoff && (
            <div className="prompt-handoff">
              <div className="prompt-section-heading">
                {batches.length > 1 ? (
                  <select
                    aria-label="Published batch"
                    value={batch?.id}
                    onChange={(event) => {
                      setMessage("");
                      setChosenBatch(event.target.value);
                    }}
                  >
                    {batches.map((b, index) => (
                      <option key={b.id} value={b.id}>
                        Batch {index + 1} ·{" "}
                        {new Date(b.createdAt).toLocaleString()}
                      </option>
                    ))}
                  </select>
                ) : (
                  <h3>Published batch</h3>
                )}
                <Button variant="link" onClick={() => void copy("instruction")}>
                  <Icon name="copy" />
                  Copy instruction
                </Button>
              </div>
              <Textarea
                ref={handoffRef}
                readOnly
                rows={4}
                aria-label="Agent handoff instruction"
                value={handoff}
              />
            </div>
          )}
        </section>
      </div>
      <footer className="prompt-builder-footer">
        <div className="prompt-copy-feedback">
          <span role="status" aria-live="polite">
            {message ||
              (needsRefresh
                ? "Feedback or the active review changed. Check the updated preview before publishing."
                : feedback.storageAvailable
                  ? workspace.cycle
                    ? feedback.saveStatus
                    : "Autosaved in this browser"
                  : "Available for this session only")}
          </span>
          {needsRefresh && (
            <Button variant="link" onClick={() => void refreshPreview()}>
              Refresh preview
            </Button>
          )}
          {copyFailed && (
            <Button
              variant="link"
              onClick={() => {
                const element =
                  copyFailed === "prompt"
                    ? previewRef.current
                    : handoffRef.current;
                element?.focus();
                element?.select();
              }}
            >
              Select {copyFailed} text
            </Button>
          )}
        </div>
        <div className="prompt-export-actions">
          <Button disabled={!prompt} onClick={() => void copy("prompt")}>
            <Icon name="copy" />
            Copy prompt
          </Button>
          {workspace.cycle && (
            <Button
              variant="secondary"
              disabled={
                !prompt || !feedback.canPublish || publishing || needsRefresh
              }
              onClick={() => void publish()}
            >
              {publishing ? "Publishing…" : "Publish to MCP"}
            </Button>
          )}
          <Button variant="secondary" disabled={!prompt} onClick={download}>
            <Icon name="download" />
            Download Markdown
          </Button>
        </div>
      </footer>
    </NativeDialog>
  );
}
