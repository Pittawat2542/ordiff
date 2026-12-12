import { ReviewScope } from "../lib/review-scope";
import {
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type {
  DiffLine,
  DiffSection,
  FeedbackAnchor,
  FeedbackComment,
} from "../types";
import { Icon } from "../icons";
import { sectionLocation } from "../lib/diff";
import { highlightDiff } from "../lib/highlight";
import {
  adjacentContext,
  countLineComments,
  findMatches,
  HIGHLIGHT_WINDOW,
  highlightWindow,
  type TextLine,
  whitespaceOnly,
  withContext,
} from "../lib/diff-lines";
import { Button } from "./ui/button";
import { NativeDialog } from "./dialogs";
import { useLineGutter } from "../hooks/use-line-gutter";
type Selection = { side: "before" | "after"; start: number; end: number };
type TextPage = {
  lines: TextLine[];
  totalLines: number;
};

function sourceLine(
  content: ReactNode,
  noNewline: boolean | undefined,
  side: "before" | "after" | "both",
) {
  const code = <code>{content}</code>;
  if (!noNewline) return code;
  const label =
    side === "both" ? "Both sides" : side === "before" ? "Before" : "After";
  return (
    <div className="line-with-ending">
      {code}
      <span>{label} · No newline at end of file</span>
    </div>
  );
}
type Display = {
  split: boolean;
  wrap: boolean;
  words: boolean;
  whitespace: boolean;
};
const displayLabels = {
  split: "Split view",
  wrap: "Wrap lines",
  words: "Word highlighting",
  whitespace: "Hide whitespace-only changes",
};

function DiffToolbar({
  section,
  display,
  setDisplay,
  narrow,
  openFull,
}: {
  section: DiffSection;
  display: Display;
  setDisplay: (value: Display) => void;
  narrow: boolean;
  openFull: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const options = useId();
  return (
    <div
      className="diff-display-bar diff-tools"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <div className="hunk-heading">
        <Icon name="code" />
        <span title={section.symbol}>{sectionLocation(section).label}</span>
        {section.language && section.language !== "Code" && (
          <span className="hunk-language">{section.language}</span>
        )}
      </div>
      <div className="diff-tools-actions">
        {section.fileId && (
          <Button
            variant="link"
            onClick={openFull}
            title="View full file"
            aria-label="View full file"
          >
            <Icon name="file" />
            <span>Full file</span>
          </Button>
        )}
        <Button
          ref={trigger}
          variant="link"
          aria-label="Diff display"
          title="Diff display"
          aria-expanded={open}
          aria-controls={options}
          onClick={() => setOpen(!open)}
        >
          <Icon name="sliders" />
          <span>Display</span>
          <Icon name="down" className="display-chevron" />
        </Button>
      </div>
      <div
        className="display-options"
        role="group"
        aria-label="Diff display"
        id={options}
        hidden={!open}
      >
        {(Object.keys(displayLabels) as (keyof Display)[]).map((key) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={display[key]}
              onChange={(e) =>
                setDisplay({ ...display, [key]: e.target.checked })
              }
            />
            {displayLabels[key]}
            {key === "split" && narrow && " (wide screens)"}
          </label>
        ))}
      </div>
    </div>
  );
}

export function DiffText({
  section,
  version,
  onAddComment,
  query: rawQuery = "",
  expanded = false,
  comments = [],
  revealAnchor,
}: {
  section: DiffSection;
  version?: string;
  onAddComment?: (scope: "file" | "section", anchor?: FeedbackAnchor) => void;
  query?: string;
  expanded?: boolean;
  comments?: FeedbackComment[];
  revealAnchor?: FeedbackAnchor | null;
}) {
  const scope = useContext(ReviewScope);
  const query = rawQuery.trim();
  const [display, setDisplay] = useState<Display>(() => {
    try {
      return {
        ...{ split: false, wrap: true, words: true, whitespace: false },
        ...JSON.parse(localStorage.getItem("ordiff.diff-display") || "{}"),
      };
    } catch {
      return { split: false, wrap: true, words: true, whitespace: false };
    }
  });
  const [selection, setSelection] = useState<Selection | null>(null),
    [extra, setExtra] = useState<DiffLine[]>(() => {
      try {
        return JSON.parse(
          sessionStorage.getItem(`ordiff.context.${version}.${section.id}`) ||
            "[]",
        );
      } catch {
        return [];
      }
    }),
    [message, setMessage] = useState(""),
    [full, setFull] = useState(false),
    [side, setSide] = useState<"before" | "after">("after"),
    [page, setPage] = useState(1),
    [text, setText] = useState<TextPage | null>(null),
    [loading, setLoading] = useState(false);
  const [narrow, setNarrow] = useState(() =>
    typeof matchMedia === "function"
      ? matchMedia("(max-width: 1023px)").matches
      : false,
  );
  const [spans, setSpans] = useState<Record<number, [number, number]>>({});
  const root = useRef<HTMLDivElement>(null),
    request = useRef(0);
  useEffect(() => {
    try {
      sessionStorage.setItem(
        `ordiff.context.${version}.${section.id}`,
        JSON.stringify(extra),
      );
    } catch {
      /* optional session position */
    }
  }, [extra, section.id, version]);
  const base = useMemo(
    () => (section.lines || []).filter((l) => expanded || !l.extra),
    [section.lines, expanded],
  );
  const lines = useMemo(() => withContext(base, extra), [base, extra]);
  const [diffPage, setDiffPage] = useState(0);
  const rendered = useMemo(
    () => lines.slice(diffPage, diffPage + 500),
    [lines, diffPage],
  );
  const lineDigits = useMemo(
    () =>
      String(
        rendered.reduce(
          (largest, line) => Math.max(largest, line.old ?? 0, line.new ?? 0),
          0,
        ),
      ).length,
    [rendered],
  );
  useEffect(() => {
    if (!revealAnchor?.startLine || !revealAnchor.side) return;
    setSelection({
      side: revealAnchor.side,
      start: revealAnchor.startLine,
      end: revealAnchor.endLine || revealAnchor.startLine,
    });
    const index = lines.findIndex(
      (l) =>
        (revealAnchor.side === "before" ? l.old : l.new) ===
        revealAnchor.startLine,
    );
    if (index >= 0) {
      setDiffPage(Math.floor(index / 500) * 500);
      requestAnimationFrame(() =>
        root.current
          ?.querySelector(
            `[data-${revealAnchor.side}="${revealAnchor.startLine}"]`,
          )
          ?.scrollIntoView?.({ block: "center" }),
      );
    } else if (section.fileId) {
      setSide(revealAnchor.side);
      setPage(Math.floor((revealAnchor.startLine - 1) / 200) * 200 + 1);
      setFull(true);
    }
  }, [revealAnchor]);
  const highlighted = useMemo(
    () => highlightDiff({ ...section, lines: rendered }),
    [section, rendered],
  );
  useEffect(() => {
    const media = matchMedia("(max-width: 1023px)");
    const change = () => setNarrow(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem("ordiff.diff-display", JSON.stringify(display));
    } catch {
      /* preferences are optional */
    }
  }, [display]);
  useEffect(() => {
    if (!display.words || typeof Worker === "undefined") return;
    const worker = new Worker(
      new URL("../lib/word-diff.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = (e) => setSpans(e.data);
    worker.postMessage(lines);
    return () => worker.terminate();
  }, [lines, display.words]);
  async function loadText(
    side: "before" | "after",
    start: number,
    limit = 200,
  ): Promise<TextPage> {
    const response = await fetch(
      `/api/snapshots/${encodeURIComponent(version!)}/files/${encodeURIComponent(section.fileId!)}/text?side=${side}&start=${start}&limit=${limit}${scope ? "&" + scope : ""}`,
    );
    const data = await response.json();
    if (!response.ok)
      throw new Error(data.error || data.message || "Text unavailable.");
    return data;
  }
  useEffect(() => {
    if (!full || !section.fileId) return;
    const sequence = ++request.current;
    setLoading(true);
    setMessage("");
    void loadText(side, page)
      .then((data) => {
        if (sequence === request.current) setText(data);
      })
      .catch((error) => {
        if (sequence === request.current) {
          setText(null);
          setMessage(error.message);
        }
      })
      .finally(() => {
        if (sequence === request.current) setLoading(false);
      });
    return () => {
      request.current++;
    };
  }, [full, side, page, section.fileId, version]);
  async function context(direction: "above" | "below") {
    setLoading(true);
    setMessage("");
    try {
      const above = direction === "above";
      const anchor = above ? lines[0] : lines.at(-1);
      if (!anchor || anchor.old === null || anchor.new === null)
        throw new Error("Use View full file to inspect this revision.");
      const count = above ? Math.min(20, anchor.old - 1, anchor.new - 1) : 20;
      if (count <= 0) {
        setMessage("Start of file.");
        return;
      }
      const offset = above ? -count : 1;
      const [before, after] = await Promise.all([
        loadText("before", anchor.old + offset, count),
        loadText("after", anchor.new + offset, count),
      ]);
      const additions = adjacentContext(before.lines, after.lines, above);
      if (!additions.length)
        setMessage("No more unchanged context here. Use View full file.");
      else
        setExtra((previous) =>
          above ? [...additions, ...previous] : [...previous, ...additions],
        );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not load context.",
      );
    } finally {
      setLoading(false);
    }
  }
  function select(side: "before" | "after", number: number, extend: boolean) {
    setSelection((previous) =>
      extend && previous?.side === side
        ? { side, start: previous.start, end: number }
        : { side, start: number, end: number },
    );
  }
  function extendRange(side: Selection["side"], from: number, to: number) {
    setSelection((previous) => ({
      side,
      start: previous?.side === side ? previous.start : from,
      end: to,
    }));
  }
  const gutter = useLineGutter(extendRange);
  const fullGutter = useLineGutter(extendRange);
  function changePage(start: number) {
    gutter.focusNextPage();
    setDiffPage(start);
    const firstMatch = matches.findIndex(
      ({ row }) => row >= start && row < start + 500,
    );
    if (firstMatch !== -1) setMatchIndex(firstMatch);
  }
  function changeFullPage(start: number) {
    fullGutter.focusNextPage();
    setSelection(null);
    setText(null);
    setPage(start);
  }
  function closeFull() {
    setFull(false);
    setSelection(null);
    setText(null);
    setLoading(false);
    setMessage("");
  }
  const announcement = (
    <span className="sr-only" role="status">
      {selection && (
        <>
          Selected {selection.side}{" "}
          {selection.start === selection.end
            ? `line ${selection.start}`
            : `lines ${Math.min(selection.start, selection.end)}–${Math.max(selection.start, selection.end)}`}
        </>
      )}
    </span>
  );
  const selectionTools = selection && (
    <div className="line-selection" role="group" aria-label="Selected lines">
      <span>
        {selection.side === "before" ? "Before" : "After"} · L
        {Math.min(selection.start, selection.end)}
        {selection.start !== selection.end &&
          `–${Math.max(selection.start, selection.end)}`}
      </span>
      {onAddComment && (
        <Button
          variant="link"
          aria-label="Comment on selected lines"
          onClick={comment}
        >
          <Icon name="comment" />
          <span>
            Comment
            <span className="line-selection-suffix">
              {" "}
              on {selection.start === selection.end ? "line" : "lines"}
            </span>
          </span>
        </Button>
      )}
      <Button
        variant="ghost"
        title="Clear line selection"
        aria-label="Clear line selection"
        onClick={() => {
          const container = (full ? fullGutter : gutter).region.ref.current;
          const endpoint = container?.querySelector<HTMLButtonElement>(
            `button[data-gutter-side="${selection.side}"][value="${selection.end}"]`,
          );
          setSelection(null);
          (
            endpoint ||
            container?.querySelector<HTMLButtonElement>("button[tabindex='0']")
          )?.focus();
        }}
      >
        <Icon name="close" />
      </Button>
    </div>
  );
  function comment() {
    if (!selection) return;
    const start = Math.min(selection.start, selection.end),
      end = Math.max(selection.start, selection.end);
    if (end - start >= 100) {
      setMessage("Select at most 100 lines.");
      return;
    }
    const chosen = full
      ? (text?.lines || [])
          .filter((l) => l.number >= start && l.number <= end)
          .map((l) => l.text)
      : lines
          .filter((l) => {
            const n = selection.side === "before" ? l.old : l.new;
            return n !== null && n >= start && n <= end;
          })
          .map((l) => l.text);
    const quote = chosen.join("\n");
    if (new TextEncoder().encode(quote).length > 16384) {
      setMessage("Select no more than 16 KiB of text.");
      return;
    }
    onAddComment?.("section", {
      snapshotId: version || "sample",
      fileId: section.fileId || section.id,
      path: section.path,
      sectionId: section.id,
      side: selection.side,
      startLine: start,
      endLine: end,
      quote,
    });
    if (full) closeFull();
  }
  const counts = useMemo(
    () => countLineComments(comments, section, version),
    [comments, section, version],
  );
  function number(side: "before" | "after", n: number | null) {
    const count = n === null ? 0 : counts[side].get(n) || 0;
    return n === null ? (
      <span className="line-number" />
    ) : (
      <button
        type="button"
        className="line-number"
        data-gutter-side={side}
        value={n}
        tabIndex={-1}
        title={`Select ${side} line ${n}. Shift-click to select a range.`}
        aria-label={`Select ${side} line ${n}`}
        aria-description={
          count ? `${count} ${count === 1 ? "comment" : "comments"}` : undefined
        }
        aria-pressed={
          selection?.side === side &&
          n >= Math.min(selection.start, selection.end) &&
          n <= Math.max(selection.start, selection.end)
        }
        onClick={(event) => select(side, n, event.shiftKey)}
      >
        {n}
        {count > 0 && (
          <span className="line-comment-count" aria-hidden="true">
            {" "}
            •
          </span>
        )}
      </button>
    );
  }
  const { matches, truncated } = useMemo(
    () => findMatches(lines, query),
    [lines, query],
  );
  const [matchIndex, setMatchIndex] = useState(0);
  const marks = useMemo(
    () => highlightWindow(matches, matchIndex),
    [matches, matchIndex],
  );
  function code(line: DiffLine, index: number) {
    if (query) {
      const hits = marks.get(index);
      if (!hits) return line.text;
      const pieces = [];
      let from = 0;
      for (const hit of hits) {
        const found = hit.column;
        pieces.push(
          line.text.slice(from, found),
          <mark
            key={found}
            data-search-match={`${index}:${found}`}
            aria-current={hit === matches[matchIndex] || undefined}
          >
            {line.text.slice(found, found + query.length)}
          </mark>,
        );
        from = found + query.length;
      }
      pieces.push(line.text.slice(from));
      return pieces;
    }
    const span = display.words ? spans[index] : undefined;
    const tokens = highlighted[index - diffPage] || [{ text: line.text }];
    // Word ranges are line-relative and may cross several syntax tokens.
    let offset = 0;
    return tokens.map(({ text, className }, i) => {
      const start = span ? Math.max(0, span[0] - offset) : 0;
      const end = span ? Math.min(text.length, span[1] - offset) : 0;
      offset += text.length;
      return (
        <span className={className} key={i}>
          {start < end ? (
            <>
              {text.slice(0, start)}
              <mark className="word-change">{text.slice(start, end)}</mark>
              {text.slice(end)}
            </>
          ) : (
            text
          )}
        </span>
      );
    });
  }
  const hideSection = useMemo(
    () => display.whitespace && whitespaceOnly(base),
    [display.whitespace, base],
  );
  const first = lines[0],
    last = lines.at(-1);
  const canExpandAbove =
    section.fileId && (first?.old ?? 0) > 1 && (first?.new ?? 0) > 1;
  const canExpandBelow =
    section.fileId && last?.old != null && last.new != null && !last.noNewline;
  const split = display.split && !narrow;
  const rows: {
    before?: { line: DiffLine; index: number };
    after?: { line: DiffLine; index: number };
  }[] = [];
  for (let i = diffPage; i < Math.min(lines.length, diffPage + 500); i++) {
    const line = lines[i];
    if (line.type === "context") {
      rows.push({ before: { line, index: i }, after: { line, index: i } });
      continue;
    }
    const removed: { line: DiffLine; index: number }[] = [],
      added: { line: DiffLine; index: number }[] = [];
    while (
      i < Math.min(lines.length, diffPage + 500) &&
      lines[i].type !== "context"
    ) {
      (lines[i].type === "remove" ? removed : added).push({
        line: lines[i],
        index: i,
      });
      i++;
    }
    i--;
    for (let k = 0; k < Math.max(removed.length, added.length); k++)
      rows.push({ before: removed[k], after: added[k] });
  }
  function jumpMatch(delta: number) {
    if (!matches.length) return;
    const index = (matchIndex + delta + matches.length) % matches.length;
    setMatchIndex(index);
    setDiffPage(Math.floor(matches[index].row / 500) * 500);
  }
  useEffect(() => {
    setMatchIndex(0);
    if (matches[0]) setDiffPage(Math.floor(matches[0].row / 500) * 500);
  }, [matches]);
  useEffect(() => {
    const match = matches[matchIndex];
    if (match)
      root.current
        ?.querySelector(`[data-search-match="${match.row}:${match.column}"]`)
        ?.scrollIntoView?.({ block: "center" });
  }, [matchIndex, diffPage, matches]);
  return (
    <div
      ref={root}
      className={`text-review ${display.wrap ? "wrap-lines" : ""}`}
      style={{ "--line-digits": lineDigits } as CSSProperties}
    >
      <a className="skip-link" href="#review-controls">
        Skip to review controls
      </a>
      {!full && announcement}
      <DiffToolbar
        section={section}
        display={display}
        setDisplay={setDisplay}
        narrow={narrow}
        openFull={() => {
          setFull(true);
          setPage(1);
          setSelection(null);
        }}
      />
      {matches.length > 0 && (
        <div className="diff-display-bar match-controls">
          <Button variant="link" onClick={() => jumpMatch(-1)}>
            Previous match
          </Button>
          <Button variant="link" onClick={() => jumpMatch(1)}>
            Next match
          </Button>
          <span aria-live="polite">
            {matchIndex + 1} of {matches.length.toLocaleString()}
            {truncated && "+"}
          </span>
        </div>
      )}
      {matches.length > HIGHLIGHT_WINDOW && (
        <p className="field-hint">
          {truncated && "Navigation is limited to the first 20,000 matches. "}
          Up to {HIGHLIGHT_WINDOW} matches are highlighted at a time.
        </p>
      )}
      {lines.length > 500 && (
        <div className="diff-display-bar">
          <span>
            {diffPage + 1}–{Math.min(diffPage + 500, lines.length)} of{" "}
            {lines.length} diff lines
          </span>
          <Button
            variant="link"
            disabled={diffPage === 0}
            onClick={() => changePage(Math.max(0, diffPage - 500))}
          >
            Previous diff lines
          </Button>
          <Button
            variant="link"
            disabled={diffPage + 500 >= lines.length}
            onClick={() => changePage(diffPage + 500)}
          >
            Next diff lines
          </Button>
        </div>
      )}
      {display.whitespace && (
        <p className="field-hint">
          Whitespace-only changes are hidden for reading. Review counts are
          unchanged.{" "}
          <Button
            variant="link"
            onClick={() => setDisplay({ ...display, whitespace: false })}
          >
            Reveal whitespace
          </Button>
        </p>
      )}
      {canExpandAbove && (
        <Button
          variant="unstyled"
          className="context-expand"
          disabled={loading}
          onClick={() => void context("above")}
        >
          <Icon name="up" />
          Show 20 lines above
        </Button>
      )}
      {hideSection ? (
        <p className="plan-notice">
          This section contains whitespace-only changes.
        </p>
      ) : split ? (
        <div
          className="split-code"
          {...gutter.region}
          role="region"
          aria-label={`${section.path} code diff`}
          tabIndex={0}
        >
          {rows.map((row, index) => (
            <div className="split-row" key={index}>
              {(["before", "after"] as const).map((side) => {
                const cell = row[side];
                return (
                  <div
                    key={side}
                    className={`split-cell ${cell?.line.type || ""}`}
                    data-split-side={side}
                    data-before={side === "before" ? cell?.line.old : undefined}
                    data-after={side === "after" ? cell?.line.new : undefined}
                    onScroll={(event) => {
                      const position = event.currentTarget.scrollLeft;
                      root.current
                        ?.querySelectorAll<HTMLElement>(
                          `[data-split-side="${side}"]`,
                        )
                        .forEach((element) => {
                          if (Math.abs(element.scrollLeft - position) > 1)
                            element.scrollLeft = position;
                        });
                    }}
                  >
                    {cell && (
                      <>
                        {number(
                          side,
                          side === "before" ? cell.line.old : cell.line.new,
                        )}
                        {sourceLine(
                          code(cell.line, cell.index),
                          cell.line.noNewline,
                          side,
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ) : (
        <div
          className="diff-code"
          {...gutter.region}
          role="region"
          aria-label={`${section.path} code diff`}
          tabIndex={0}
        >
          {rendered.map((line, offset) => {
            const index = offset + diffPage;
            return (
              <div
                className={`diff-line ${line.type}`}
                key={`${line.old}:${line.new}:${index}`}
                data-line={line.new ?? line.old}
                data-before={line.old}
                data-after={line.new}
              >
                {number("before", line.old)}
                {number("after", line.new)}
                <span
                  className="diff-marker"
                  role="img"
                  aria-label={
                    line.type === "add"
                      ? "Added"
                      : line.type === "remove"
                        ? "Removed"
                        : "Unchanged"
                  }
                >
                  {line.type === "add"
                    ? "+"
                    : line.type === "remove"
                      ? "−"
                      : ""}
                </span>
                {sourceLine(
                  code(line, index),
                  line.noNewline,
                  line.type === "context"
                    ? "both"
                    : line.type === "remove"
                      ? "before"
                      : "after",
                )}
              </div>
            );
          })}
        </div>
      )}
      {!full && selectionTools}
      {canExpandBelow && (
        <Button
          variant="unstyled"
          className="context-expand"
          disabled={loading}
          onClick={() => void context("below")}
        >
          <Icon name="down" />
          Show 20 lines below
        </Button>
      )}
      <span role="status" className="field-hint">
        {message}
      </span>
      <NativeDialog
        open={full}
        onClose={closeFull}
        titleId="full-file-title"
        className="sheet-dialog full-file-dialog"
      >
        <header>
          <h2 id="full-file-title">{section.path}</h2>
          <Button variant="secondary" onClick={closeFull}>
            Return to section
          </Button>
        </header>
        <div className="diff-display-bar">
          <label>
            Revision
            <select
              value={side}
              onChange={(e) => {
                setSide(e.target.value as "before" | "after");
                setText(null);
                setPage(1);
                setSelection(null);
              }}
            >
              <option value="before">Before</option>
              <option value="after">After</option>
            </select>
          </label>
          <Button
            variant="link"
            disabled={page === 1}
            onClick={() => changeFullPage(Math.max(1, page - 200))}
          >
            Previous lines
          </Button>
          <Button
            variant="link"
            disabled={!text || page + 200 > text.totalLines}
            onClick={() => changeFullPage(page + 200)}
          >
            Next lines
          </Button>
        </div>
        <p role="status">
          {loading
            ? "Loading captured text…"
            : message ||
              `${page}–${Math.min(page + 199, text?.totalLines || 0)} of ${text?.totalLines || 0} lines`}
        </p>
        {full && announcement}
        <div className="full-file-code" {...fullGutter.region}>
          {text?.lines.map((line) => (
            <div key={line.number}>
              {number(side, line.number)}
              {sourceLine(line.text, line.noNewline, side)}
            </div>
          ))}
        </div>
        {full && selectionTools}
      </NativeDialog>
    </div>
  );
}
