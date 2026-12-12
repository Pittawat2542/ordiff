import { ReviewScope } from "./lib/review-scope";
import { lazy, memo, Suspense, useContext, useEffect, useState } from "react";
import {
  fileUrl,
  formatSize,
  MAX_PREVIEW_BYTES,
  previewKind,
} from "./lib/file-preview";
const FilePreview = lazy(() => import("./components/file-preview"));
import { DiffText } from "./components/diff-text";
import { Icon, roleIcons } from "./icons";
import { changeCounts } from "./lib/diff";
import { referencesFile } from "./lib/diff-lines";
import { Button } from "./components/ui/button";
import type {
  DiffSection,
  FeedbackAnchor,
  FeedbackComment,
  GitMode,
} from "./types";

function modeLabel(mode: GitMode) {
  const names = {
    "100644": "regular file",
    "100755": "executable",
    "120000": "symbolic link",
  };
  return `${mode} (${names[mode]})`;
}

function fileMode({ before, after }: NonNullable<DiffSection["modes"]>) {
  if (!before && after) return `Added ${modeLabel(after)}`;
  if (before && !after) return `Deleted ${modeLabel(before)}`;
  if (!before || !after) return "";
  if (before === after) return modeLabel(before);
  return `${modeLabel(before)} → ${modeLabel(after)}`;
}

export function ChangeCounts({ sections }: { sections: DiffSection[] }) {
  const count = changeCounts(sections);
  return (
    <>
      <span className="add-count">+{count.add}</span>
      <span className="remove-count">−{count.remove}</span>
    </>
  );
}
interface DiffViewProps {
  section: DiffSection;
  expanded?: boolean;
  onToggleContext?: () => void;
  version?: string;
  scope?: string;
  onAddComment?: (scope: "file" | "section", anchor?: FeedbackAnchor) => void;
  query?: string;
  comments?: FeedbackComment[];
  revealAnchor?: FeedbackAnchor | null;
  onReveal?: () => void;
}
export const DiffView = memo(function DiffView(props: DiffViewProps) {
  const { revealAnchor, onReveal } = props;
  useEffect(() => {
    if (revealAnchor) onReveal?.();
  }, [revealAnchor, onReveal]);
  return (
    <ReviewScope.Provider value={props.scope || ""}>
      <DiffPanel
        key={`${props.section.id}:${props.version || "sample"}`}
        {...props}
      />
    </ReviewScope.Provider>
  );
});
function DiffPanel({
  section,
  expanded = false,
  onToggleContext,
  version,
  onAddComment,
  query,
  comments,
  revealAnchor,
}: DiffViewProps) {
  const scope = useContext(ReviewScope);
  const kind = previewKind(section);
  const canPreview = kind !== "unsupported" || section.binary;
  const compareVersions = Boolean(
    section.file?.before &&
    section.file.after &&
    (section.binary || !["markdown", "csv", "unsupported"].includes(kind)),
  );
  const [selectedMode, setMode] = useState<"diff" | "preview">(
    section.binary ? "preview" : "diff",
  );
  const reveal =
    revealAnchor?.startLine &&
    revealAnchor.side &&
    referencesFile(revealAnchor, section, version) &&
    (!revealAnchor.sectionId || revealAnchor.sectionId === section.id)
      ? revealAnchor
      : null;
  const mode = reveal ? "diff" : selectedMode;
  useEffect(() => {
    if (reveal) setMode("diff");
  }, [reveal]);
  const [side, setSide] = useState<"before" | "after">(
    section.file?.after === null ? "before" : "after",
  );
  const revision = section.file?.[side];
  const download =
    section.file && version && revision && revision.size <= MAX_PREVIEW_BYTES
      ? fileUrl(section.id, version, side, undefined, undefined, scope)
      : undefined;
  const split = section.path.lastIndexOf("/");
  const allLines = section.lines || [];
  return (
    <article className="diff-card" id="active-diff">
      <div className="diff-sticky-header">
        <div className="diff-card-header">
          <span className="file-type">
            <Icon name={roleIcons[section.role] || "file"} />
          </span>
          <div className="file-title">
            <span className="file-path">
              <span>{section.path.slice(0, split + 1)}</span>
              <strong>{section.path.slice(split + 1)}</strong>
            </span>
            <span className="diff-counts" hidden={section.binary}>
              <ChangeCounts sections={[section]} />
            </span>
          </div>
          {onAddComment && (
            <div className="comment-scope" role="group" aria-label="Comment on">
              <span>
                <Icon name="comment" />
                Comment on
              </span>
              <Button
                variant="unstyled"
                title="Comment on this entire file"
                aria-label="Add file comment"
                onClick={() => onAddComment("file")}
              >
                File
              </Button>
              <Button
                variant="unstyled"
                title="Comment on this section"
                aria-label="Add section comment"
                onClick={() => onAddComment("section")}
              >
                Section
              </Button>
            </div>
          )}
        </div>
      </div>
      {section.modes && (
        <div className="diff-display-bar file-mode">
          File mode · {fileMode(section.modes)}
        </div>
      )}
      {canPreview && (
        <div className="file-view-toolbar">
          <div className="file-view-tabs" role="tablist" aria-label="File view">
            {(["diff", "preview"] as const).map((view) => (
              <Button
                variant="unstyled"
                key={view}
                role="tab"
                id={`file-tab-${view}`}
                aria-selected={mode === view}
                aria-controls="file-view-panel"
                tabIndex={mode === view ? 0 : -1}
                onClick={() => setMode(view)}
                onKeyDown={(event) => {
                  if (
                    ["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                      event.key,
                    )
                  ) {
                    event.preventDefault();
                    const next =
                      event.key === "Home"
                        ? "diff"
                        : event.key === "End"
                          ? "preview"
                          : mode === "diff"
                            ? "preview"
                            : "diff";
                    setMode(next);
                    document.getElementById(`file-tab-${next}`)?.focus();
                  }
                }}
              >
                {view === "preview"
                  ? "Preview"
                  : section.binary
                    ? "Details"
                    : "Diff"}
              </Button>
            ))}
          </div>
          {(mode === "preview" || section.binary) && section.symbol && (
            <span className="preview-symbol">{section.symbol}</span>
          )}
          {mode === "preview" &&
            !compareVersions &&
            section.file?.before &&
            section.file.after && (
              <div
                className="file-version-switch"
                role="group"
                aria-label="File version"
              >
                <Button
                  variant="unstyled"
                  aria-pressed={side === "before"}
                  onClick={() => setSide("before")}
                >
                  Original
                </Button>
                <Button
                  variant="unstyled"
                  aria-pressed={side === "after"}
                  onClick={() => setSide("after")}
                >
                  Working tree
                </Button>
              </div>
            )}
          {download && !(mode === "preview" && compareVersions) && (
            <a
              className="file-download"
              href={download}
              download={section.path.split("/").at(-1)}
            >
              <Icon name="download" /> Download
            </a>
          )}
        </div>
      )}
      <div
        id="file-view-panel"
        role={canPreview ? "tabpanel" : undefined}
        aria-labelledby={canPreview ? `file-tab-${mode}` : undefined}
      >
        {canPreview && mode === "preview" ? (
          compareVersions ? (
            <FileComparison section={section} version={version} />
          ) : (
            <Suspense
              fallback={
                <div className="preview-loading" role="status">
                  Opening preview…
                </div>
              }
            >
              <FilePreview section={section} version={version} side={side} />
            </Suspense>
          )
        ) : section.binary ? (
          <div className="binary-change">
            <Icon name="file" />
            <p>
              {allLines[0]?.text || "Inspect this binary file in your editor."}
            </p>
          </div>
        ) : (
          <DiffText
            section={section}
            version={version}
            onAddComment={onAddComment}
            query={query}
            expanded={expanded}
            comments={comments}
            revealAnchor={reveal}
          />
        )}
      </div>
      {mode === "diff" &&
        onToggleContext &&
        allLines.some((line) => line.extra) && (
          <div className="diff-card-footer">
            <Button
              variant="unstyled"
              className="context-button"
              aria-expanded={expanded}
              onClick={onToggleContext}
            >
              <Icon name={expanded ? "up" : "down"} />
              {expanded ? "Hide extra context" : "Show surrounding context"}
            </Button>
          </div>
        )}
    </article>
  );
}

function FileComparison({ section, version }: DiffViewProps) {
  const scope = useContext(ReviewScope);
  return (
    <div className="file-comparison" role="group" aria-label="File comparison">
      <div className="file-comparison-grid">
        {(["before", "after"] as const).map((side) => {
          const revision = section.file![side]!;
          const original = side === "before";
          return (
            <section
              key={side}
              className="file-comparison-pane"
              aria-label={original ? "Original file" : "Working tree file"}
            >
              <div className="file-comparison-header">
                <h3>{original ? "Original" : "Working tree"}</h3>
                <span>{formatSize(revision.size)}</span>
                {version && revision.size <= MAX_PREVIEW_BYTES && (
                  <a
                    className="file-download"
                    href={fileUrl(
                      section.id,
                      version,
                      side,
                      undefined,
                      undefined,
                      scope,
                    )}
                    download={section.path.split("/").at(-1)}
                    aria-label={
                      original
                        ? "Download original file"
                        : "Download working tree file"
                    }
                  >
                    <Icon name="download" /> Download
                  </a>
                )}
              </div>
              <Suspense
                fallback={
                  <div className="preview-loading" role="status">
                    Opening preview…
                  </div>
                }
              >
                <FilePreview
                  section={section}
                  version={version}
                  side={side}
                  showCaption={false}
                />
              </Suspense>
            </section>
          );
        })}
      </div>
    </div>
  );
}
