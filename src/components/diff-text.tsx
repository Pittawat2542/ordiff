import { ReviewScope } from "../lib/review-scope";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type UIEvent,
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
  type Match,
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

const markers = {
  add: { label: "Added", sign: "+", side: "after" },
  remove: { label: "Removed", sign: "−", side: "before" },
  context: { label: "Unchanged", sign: "", side: "both" },
} as const;

const CurrentMatch = createContext<Match | undefined>(undefined);
function SearchHit({ hit, text }: { hit: Match; text: string }) {
  const active = hit === useContext(CurrentMatch);
  return (
    <mark
      data-search-match={`${hit.row}:${hit.column}`}
      aria-current={active || undefined}
    >
      {text}
    </mark>
  );
}

// Each programmatic scroll emits its own event, sometimes at a clamped offset.
const synced = new WeakMap<HTMLElement, number>();
function syncScroll({ currentTarget: cell }: UIEvent<HTMLDivElement>) {
  const left = cell.scrollLeft;
  if (synced.get(cell) === left) return;
  synced.delete(cell);
  cell
    .closest(".split-code")
    ?.querySelectorAll<HTMLElement>(`[data-split-side="${cell.dataset.splitSide}"]`)
    .forEach((peer) => {
      if (Math.abs(peer.scrollLeft - left) <= 1) return;
      peer.scrollLeft = left;
      synced.set(peer, peer.scrollLeft);
    });
}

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
  const location = useMemo(() => sectionLocation(section), [section]);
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
        <span title={section.symbol}>{location.label}</span>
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
    const defaults = { split: false, wrap: true, words: true, whitespace: false };
    try {
      return { ...defaults, ...JSON.parse(localStorage.getItem("ordiff.diff-display") || "{}") };
    } catch {
      return defaults;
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
  const [words, setWords] = useState<{
    lines: DiffLine[];
    spans: Record<number, [number, number]>;
  }>();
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
  const hideSection = useMemo(
    () => display.whitespace && whitespaceOnly(base),
    [display.whitespace, base],
  );
  const showSyntax = !query && !hideSection;
  const highlighted = useMemo(
    () => (showSyntax ? highlightDiff({ ...section, lines: rendered }) : []),
    [section, rendered, showSyntax],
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
  const spans = display.words && words?.lines === lines ? words.spans : undefined;
  useEffect(() => {
    if (!showSyntax || !display.words || spans || typeof Worker === "undefined") return;
    // The worker pairs consecutive deletion and insertion runs.
    if (!lines.some((line, i) => line.type === "remove" && lines[i + 1]?.type === "add")) return;
    const worker = new Worker(new URL("../lib/word-diff.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (e) => setWords({ lines, spans: e.data });
    worker.postMessage(lines);
    return () => worker.terminate();
  }, [lines, display.words, showSyntax, spans]);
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
  function expandButton(direction: "above" | "below") {
    return (
      <Button
        variant="unstyled"
        className="context-expand"
        disabled={loading}
        onClick={() => void context(direction)}
      >
        <Icon name={direction === "above" ? "up" : "down"} />
        Show 20 lines {direction}
      </Button>
    );
  }
  const select = useCallback((side: Selection["side"], from: number, to: number, extend = true) => {
    setSelection((previous) => ({
      side,
      start: extend && previous?.side === side ? previous.start : from,
      end: to,
    }));
  }, []);
  const gutter = useLineGutter(select);
  const fullGutter = useLineGutter(select);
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
  const number = useCallback(
    (side: Selection["side"], n: number | null) => {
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
          aria-description={count ? `${count} ${count === 1 ? "comment" : "comments"}` : undefined}
          aria-pressed={
            selection?.side === side &&
            n >= Math.min(selection.start, selection.end) &&
            n <= Math.max(selection.start, selection.end)
          }
          onClick={({ shiftKey }) => select(side, n, n, shiftKey)}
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
    },
    [counts, selection, select],
  );
  const { matches, truncated } = useMemo(
    () => findMatches(lines, query),
    [lines, query],
  );
  const [matchIndex, setMatchIndex] = useState(0);
  const windowStart = matchIndex - (matchIndex % HIGHLIGHT_WINDOW);
  const code = useMemo(() => {
    if (hideSection) return [];
    const marks = highlightWindow(matches, windowStart);
    return rendered.map((line, row) => {
      const index = diffPage + row;
      if (query) {
        const hits = marks.get(index);
        if (!hits) return line.text;
        const pieces = [];
        let from = 0;
        for (const hit of hits) {
          const found = hit.column;
          pieces.push(
            line.text.slice(from, found),
            <SearchHit key={found} hit={hit} text={line.text.slice(found, found + query.length)} />,
          );
          from = found + query.length;
        }
        pieces.push(line.text.slice(from));
        return pieces;
      }
      const span = spans?.[index];
      const tokens = highlighted[row] || [{ text: line.text }];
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
    });
  }, [rendered, matches, windowStart, diffPage, query, hideSection, spans, highlighted]);
  const first = lines[0],
    last = lines.at(-1);
  const canExpandAbove =
    section.fileId && (first?.old ?? 0) > 1 && (first?.new ?? 0) > 1;
  const canExpandBelow =
    section.fileId && last?.old != null && last.new != null && !last.noNewline;
  const split = display.split && !narrow;
  const rows = useMemo(() => {
    if (hideSection) return null;
    if (!split)
      return rendered.map((line, i) => {
        const { label, sign, side } = markers[line.type];
        return (
          <div
            className={`diff-line ${line.type}`}
            key={`${line.old}:${line.new}:${i + diffPage}`}
            data-line={line.new ?? line.old}
            data-before={line.old}
            data-after={line.new}
          >
            {number("before", line.old)}
            {number("after", line.new)}
            <span className="diff-marker" role="img" aria-label={label}>
              {sign}
            </span>
            {sourceLine(code[i], line.noNewline, side)}
          </div>
        );
      });

    // Zip each edit in source order. Context starts a fresh pair of columns.
    const pairs: Partial<Record<Selection["side"], number>>[] = [];
    let before = 0,
      after = 0;
    rendered.forEach(({ type }, i) => {
      if (type === "context") before = after = pairs.push({ before: i, after: i });
      else if (type === "remove") (pairs[before++] ??= {}).before = i;
      else (pairs[after++] ??= {}).after = i;
    });
    return pairs.map((pair, row) => (
      <div className="split-row" key={row}>
        {(["before", "after"] as const).map((side) => {
          const i = pair[side];
          const line = i === undefined ? undefined : rendered[i];
          return (
            <div
              key={side}
              className={`split-cell ${line?.type || ""}`}
              data-split-side={side}
              data-before={side === "before" ? line?.old : undefined}
              data-after={side === "after" ? line?.new : undefined}
              onScroll={syncScroll}
            >
              {line && (
                <>
                  {number(side, side === "before" ? line.old : line.new)}
                  {sourceLine(code[i!], line.noNewline, side)}
                </>
              )}
            </div>
          );
        })}
      </div>
    ));
  }, [rendered, code, number, diffPage, split, hideSection]);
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
  // Reveal the first copy of a split hit after App restores the section scroll.
  useEffect(() => {
    if (matches[matchIndex])
      root.current?.querySelector("mark[aria-current]")?.scrollIntoView?.({ block: "center" });
  }, [matches, matchIndex, diffPage]);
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
      {canExpandAbove && expandButton("above")}
      {hideSection ? (
        <p className="plan-notice">
          This section contains whitespace-only changes.
        </p>
      ) : (
        <div
          className={split ? "split-code" : "diff-code"}
          {...gutter.region}
          role="region"
          aria-label={`${section.path} code diff`}
          tabIndex={0}
        >
          <CurrentMatch value={matches[matchIndex]}>{rows}</CurrentMatch>
        </div>
      )}
      {!full && selectionTools}
      {canExpandBelow && expandButton("below")}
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
