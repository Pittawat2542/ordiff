import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { DiffView } from "../../src/diff-view";
import type { DiffLine, DiffSection, FeedbackAnchor } from "../../src/types";

function section(lines: DiffLine[], id = "a"): DiffSection {
  return { id, fileId: id, path: id + ".txt", role: "Code", lines };
}
const unchanged = (n: number): DiffLine => ({
  type: "context",
  old: n,
  new: n,
  text: "Line " + n,
});
const removed = (n: number, text: string): DiffLine => ({
  type: "remove",
  old: n,
  new: null,
  text,
});
const added = (n: number, text: string): DiffLine => ({
  type: "add",
  old: null,
  new: n,
  text,
});

test.each([
  [
    "a moved statement",
    [removed(1, "prepare()"), unchanged(2), added(3, "prepare()")],
  ],
  ["a line split", [removed(1, "foo bar"), added(1, "foo"), added(2, "bar")]],
  ["a possible missing final newline", [removed(1, "foo"), added(1, "foo")]],
  [
    "a possible final newline change alongside reindentation",
    [removed(1, "foo"), removed(2, "bar"), added(1, "  foo"), added(2, "bar")],
  ],
] as const)("hiding whitespace preserves %s", (_, lines) => {
  localStorage.setItem("ordiff.diff-display", '{"whitespace":true}');
  render(<DiffView section={section([...lines])} />);
  expect(
    screen.queryByRole("region", { name: /code diff/ }),
  ).toBeInTheDocument();
});

test("hiding whitespace permits revealing an indentation-only change", () => {
  localStorage.setItem("ordiff.diff-display", '{"whitespace":true}');
  render(
    <DiffView section={section([removed(1, "foo"), added(1, "  foo")])} />,
  );
  expect(screen.queryByRole("region", { name: /code diff/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reveal whitespace" }));
  expect(within(screen.getByRole("region")).getAllByText("foo")).toHaveLength(
    2,
  );
});

test("the diff exposes mode changes alongside content and never previews a link as Markdown", () => {
  const file = {
    ...section([removed(1, "old"), added(1, "target.sh")]),
    path: "file.md",
  };
  const view = render(
    <DiffView
      section={{
        ...file,
        modes: { before: "100644", after: "100755" },
      }}
    />,
  );
  expect(screen.getByText(/100644.*100755.*executable/i)).toBeVisible();
  view.rerender(
    <DiffView
      section={{
        ...file,
        modes: { before: "100644", after: "120000" },
      }}
    />,
  );
  expect(screen.getByText(/100644.*120000.*symbolic link/i)).toBeVisible();
  expect(screen.getByText("target.sh")).toBeVisible();
  expect(screen.queryByRole("tab", { name: "Preview" })).toBeNull();
});

test.each([false, true])(
  "a final newline change survives whitespace hiding without adding a source row (split = %s)",
  (split) => {
    localStorage.setItem(
      "ordiff.diff-display",
      JSON.stringify({ split, whitespace: true }),
    );
    render(
      <DiffView
        section={section([
          removed(1, "foo"),
          { ...added(1, "  foo"), noNewline: true },
        ])}
      />,
    );
    const region = screen.getByRole("region");
    expect(
      within(region).getByText(/after.*no newline at end of file/i),
    ).toBeVisible();
    expect(within(region).getAllByRole("button")).toHaveLength(2);
    expect(
      Array.from(region.querySelectorAll("code"), (c) => c.textContent),
    ).toEqual(["foo", "  foo"]);
  },
);

test("diff and full file distinguish the original side's missing terminator", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      lines: [{ number: 1, text: "a", noNewline: true }],
      totalLines: 1,
    }),
  );
  render(
    <DiffView
      version="v1"
      section={section([
        { ...removed(1, "a"), noNewline: true },
        added(1, "a"),
      ])}
    />,
  );
  expect(screen.getByText(/before.*no newline at end of file/i)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "View full file" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("combobox"), {
    target: { value: "before" },
  });
  expect(
    await dialog.findByText(/before.*no newline at end of file/i),
  ).toBeVisible();
  expect(
    dialog.queryByRole("button", { name: "Select before line 2" }),
  ).toBeNull();
});

test("expanded context stops before a separate final newline edit", async () => {
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json({
      lines: [
        { number: 2, text: "common" },
        { number: 3, text: "end", noNewline: path.includes("side=before") },
      ],
      totalLines: 3,
    }),
  );
  render(
    <DiffView version="v1" section={section([unchanged(1)], "newline")} />,
  );
  await expand("below");
  expect(screen.getByText("common")).toBeVisible();
  expect(screen.queryByText("end")).toBeNull();
});

const anchor: FeedbackAnchor = {
  snapshotId: "v1",
  fileId: "a",
  sectionId: "a",
  path: "a.txt",
  side: "after",
  startLine: 100,
  endLine: 101,
};
const comment = {
  id: "note",
  path: "a.txt",
  text: "Inspect",
  intent: "note" as const,
  anchor,
};

function gutter(side: string, line: number) {
  return screen.getByRole("button", { name: `Select ${side} line ${line}` });
}

test("file and section feedback stay separate from a dismissible line selection", () => {
  const scopes: string[] = [];
  render(
    <DiffView
      section={section([unchanged(17), unchanged(18)])}
      onAddComment={(scope, range) =>
        scopes.push(
          range ? `${range.side} ${range.startLine}–${range.endLine}` : scope,
        )
      }
    />,
  );
  const actions = within(screen.getByRole("group", { name: "Comment on" }));
  fireEvent.click(actions.getByRole("button", { name: "Add file comment" }));
  fireEvent.click(actions.getByRole("button", { name: "Add section comment" }));
  fireEvent.click(gutter("after", 17));
  fireEvent.click(gutter("after", 18), { shiftKey: true });
  const selection = within(
    screen.getByRole("group", { name: "Selected lines" }),
  );
  expect(selection.getByText(/After · L17–18/)).toBeVisible();
  fireEvent.click(
    selection.getByRole("button", { name: "Comment on selected lines" }),
  );
  expect(scopes).toEqual(["file", "section", "after 17–18"]);
  fireEvent.click(
    selection.getByRole("button", { name: "Clear line selection" }),
  );
  expect(gutter("after", 18)).toHaveFocus();
  expect(gutter("after", 17)).toHaveAttribute("aria-pressed", "false");
  expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();
});

test("display settings close on Escape without losing the chosen layout", () => {
  render(<DiffView section={section([unchanged(1)])} />);
  const button = screen.getByRole("button", { name: "Diff display" });
  fireEvent.click(button);
  const split = screen.getByRole("checkbox", { name: "Split view" });
  fireEvent.click(split);
  fireEvent.keyDown(split, { key: "Escape" });
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(button);
  expect(screen.getByRole("checkbox", { name: "Split view" })).toBeChecked();
});

test("synchronized split scrolling doesn't bounce back from a shorter line", () => {
  localStorage.setItem("ordiff.diff-display", '{"split":true,"wrap":false}');
  render(<DiffView section={section([unchanged(1), unchanged(2)])} />);
  const [long, short] = screen.getByRole("region")
    .querySelectorAll<HTMLElement>('[data-split-side="after"]');
  // Simulate the browser clamping the short line to its maximum offset.
  let offset = 0;
  Object.defineProperty(short, "scrollLeft", {
    get: () => offset,
    set: (value) => { offset = Math.min(value, 20); },
  });
  long.scrollLeft = 80;
  fireEvent.scroll(long);
  expect(short.scrollLeft).toBe(20);
  fireEvent.scroll(short);
  expect(long.scrollLeft).toBe(80);
  short.scrollLeft = 10;
  fireEvent.scroll(short);
  expect(long.scrollLeft).toBe(10);
});

test("word changes keep surrounding syntax and the exact source text", () => {
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (message: { data: Record<number, number[]> }) => void;
      postMessage() {
        this.onmessage?.({ data: { 0: [15, 16], 1: [15, 17] } });
      }
      terminate() {}
    },
  );
  const before = "const answer = 1;";
  const after = "const answer = 42;";
  const file = {
    ...section([removed(1, before), added(1, after)]),
    path: "answer.ts",
  };
  render(<DiffView section={file} />);
  const region = screen.getByRole("region");
  expect(within(region).getAllByText("const")).toHaveLength(2);
  expect(
    Array.from(region.querySelectorAll("mark"), (mark) => mark.textContent),
  ).toEqual(["1", "42"]);
  expect(
    Array.from(region.querySelectorAll("code"), (code) => code.textContent),
  ).toEqual([before, after]);
});

test("an all-new file needs no worker copy for word comparisons", () => {
  let copied = 0;
  vi.stubGlobal("Worker", class {
    postMessage(lines: DiffLine[]) { copied += lines.length; }
    terminate() {}
  });
  render(<DiffView section={section([added(1, "new file")])} />);
  expect(screen.getByText("new file")).toBeVisible();
  expect(copied).toBe(0);
});

test("the beginning of a file offers downward context only", () => {
  render(<DiffView version="v1" section={section([unchanged(1)])} />);
  expect(
    screen.queryByRole("button", { name: "Show 20 lines above" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Show 20 lines below" }),
  ).toBeEnabled();
});

test("line comment counts are local to the file and side", () => {
  const props = { comments: [comment], version: "v1" };
  const view = render(
    <DiffView {...props} section={section([unchanged(100), unchanged(101)])} />,
  );
  expect(gutter("after", 100)).toHaveAccessibleDescription(/1 comment/);
  expect(gutter("after", 101)).toHaveAccessibleDescription(/1 comment/);
  expect(gutter("before", 100)).not.toHaveAccessibleDescription(/comment/);
  view.rerender(
    <DiffView {...props} section={section([unchanged(100)], "b")} />,
  );
  expect(gutter("after", 100)).not.toHaveAccessibleDescription(/comment/);
});

test("feedback changes do not rescan the entire diff", () => {
  let reads = 0;
  const file = section([
    ...Array.from({ length: 500 }, (_, i) => removed(i + 1, "old")),
    {
      ...removed(501, "off page"),
      get type() { reads++; return "remove" as const; },
      get extra() { reads++; return false; },
      get new() { reads++; return null; },
    },
    removed(502, "end"),
  ]);
  const props = { section: file, version: "v1", onToggleContext() {} };
  const view = render(<DiffView {...props} />);
  expect(screen.getByText("−502")).toBeInTheDocument();
  reads = 0;
  view.rerender(<DiffView {...props} comments={[comment]} />);
  expect(reads).toBe(0);
});

test("revealing a range does not select a line in another file or snapshot", () => {
  const a = section([unchanged(100)]);
  const b = section([unchanged(100)], "b");
  const view = render(
    <DiffView version="v1" section={a} revealAnchor={anchor} />,
  );
  expect(gutter("after", 100)).toHaveAttribute("aria-pressed", "true");
  view.rerender(<DiffView version="v1" section={b} revealAnchor={anchor} />);
  expect(gutter("after", 100)).toHaveAttribute("aria-pressed", "false");
  view.rerender(<DiffView version="v2" section={a} revealAnchor={anchor} />);
  expect(gutter("after", 100)).toHaveAttribute("aria-pressed", "false");
});

test("a reveal request cannot open an unrelated file's full-file dialog", () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ lines: [], totalLines: 0 }),
  );
  render(
    <DiffView
      version="v1"
      section={section([unchanged(3)], "c")}
      revealAnchor={anchor}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a committed reveal is consumed before returning to the same section", () => {
  function Review({ id }: { id: string }) {
    const [reveal, setReveal] = useState<FeedbackAnchor | null>(anchor);
    return (
      <DiffView
        version="v1"
        section={section([unchanged(100)], id)}
        revealAnchor={reveal}
        onReveal={() => setReveal(null)}
      />
    );
  }
  const view = render(<Review id="a" />);
  expect(gutter("after", 100)).toHaveAttribute("aria-pressed", "true");
  view.rerender(<Review id="b" />);
  view.rerender(<Review id="a" />);
  expect(gutter("after", 100)).toHaveAttribute("aria-pressed", "false");
});

test("revealing a line returns from Preview to Diff", () => {
  const file = { ...section([unchanged(100)]), path: "a.md" };
  const view = render(<DiffView version="v1" section={file} />);
  fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
  view.rerender(
    <DiffView
      version="v1"
      section={file}
      revealAnchor={{ ...anchor, path: "a.md" }}
    />,
  );
  expect(screen.getByRole("tab", { name: "Diff" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(gutter("after", 100)).toHaveAttribute("aria-pressed", "true");
});

function mockTextPages(change?: number) {
  vi.stubGlobal("fetch", async (path: string) => {
    const params = new URL(path, "http://localhost").searchParams;
    const start = Number(params.get("start"));
    const side = params.get("side");
    return Response.json({
      totalLines: 600,
      lines: Array.from({ length: Number(params.get("limit")) }, (_, i) => ({
        number: i + start,
        text:
          i + start === change && side === "before"
            ? "Old"
            : "Line " + (i + start),
      })),
    });
  });
}

async function expand(direction: "above" | "below") {
  await act(async () => {
    fireEvent.click(screen.getByText("Show 20 lines " + direction));
  });
}

test("three upward expansions interleaved with a downward expansion keep source order", async () => {
  mockTextPages();
  render(
    <DiffView version="v1" section={section([unchanged(100)], "ordered")} />,
  );
  await expand("above");
  await expand("below");
  await expand("above");
  await expand("above");
  const lines = within(screen.getByRole("region"))
    .getAllByText(/^Line \d+$/)
    .map((line) => line.textContent);
  expect(lines).toEqual(
    Array.from({ length: 81 }, (_, i) => "Line " + (40 + i)),
  );
});

test("expanding above includes only contiguous context nearest the hunk", async () => {
  mockTextPages(96);
  render(
    <DiffView version="v1" section={section([unchanged(100)], "adjacent")} />,
  );
  await expand("above");
  await expand("above");
  expect(
    within(screen.getByRole("region"))
      .getAllByText(/^Line \d+$/)
      .map((line) => line.textContent),
  ).toEqual(["Line 97", "Line 98", "Line 99", "Line 100"]);
});

test("restoring previously expanded context keeps a unique contiguous range", () => {
  sessionStorage.setItem(
    "ordiff.context.v1.saved",
    JSON.stringify([
      unchanged(99),
      unchanged(98),
      unchanged(98),
      unchanged(96),
      unchanged(102),
    ]),
  );
  render(
    <DiffView version="v1" section={section([unchanged(100)], "saved")} />,
  );
  expect(
    within(screen.getByRole("region"))
      .getAllByText(/^Line \d+$/)
      .map((line) => line.textContent),
  ).toEqual(["Line 98", "Line 99", "Line 100"]);
});

test("a 416 KB line with 32,000 matches has bounded highlights and a visible limit", () => {
  const source = '{"id":"ABC123","value":5},'.repeat(16_000);
  const html = renderToStaticMarkup(
    <DiffView section={section([added(1, source)])} query="a" />,
  );
  const marks = html.match(/<mark /g) || [];
  expect(marks.length).toBeGreaterThan(0);
  expect(marks.length).toBeLessThan(500);
  expect(html).toMatch(/first 20,000/i);
});

test("match navigation reaches hits outside the first highlight window and preserves all text", () => {
  const source = "aB".repeat(1024);
  const file = section([added(1, source)]);
  const view = render(<DiffView section={file} query=" A " />);
  const region = screen.getByRole("region");
  expect(region.querySelector("mark")?.textContent).toBe("a");
  fireEvent.click(screen.getByRole("button", { name: "Previous match" }));
  expect(
    region.querySelector("mark[aria-current=true]")?.nextSibling?.textContent,
  ).toBe("B");
  expect(region.querySelector("code")?.textContent).toBe(source);
  view.rerender(<DiffView section={file} query="" />);
  expect(region.querySelector("mark")).toBeNull();
});

test.each([false, true])(
  "stepping through matches and editing feedback reuse untouched rows (split = %s)",
  (split) => {
    localStorage.setItem("ordiff.diff-display", JSON.stringify({ split }));
    let reads = 0;
    const file = section([
      unchanged(100), unchanged(101),
      { ...unchanged(102), get text() { reads++; return "unrelated"; } },
    ]);
    const props = { section: file, query: "line", version: "v1" };
    const view = render(<DiffView {...props} comments={[comment]} />);
    const region = screen.getByRole("region");
    expect(region).toHaveTextContent("unrelated");
    reads = 0;
    fireEvent.click(screen.getByText("Next match"));
    view.rerender(<DiffView {...props} comments={[{ ...comment, text: "Edited" }]} />);
    const current = region.querySelectorAll('mark[aria-current="true"]');
    expect(current).toHaveLength(split ? 2 : 1);
    expect(current[0]).toHaveAttribute("data-search-match", "1:0");
    expect(gutter("after", 101)).toHaveAccessibleDescription("1 comment");
    expect(reads).toBe(0);
    view.rerender(<DiffView {...props} comments={[]} />);
    expect(gutter("after", 101)).not.toHaveAccessibleDescription(/comment/);
  },
);

test("paging the source manually moves the search window to the new page", () => {
  const file = section(
    Array.from({ length: 501 }, (_, i) => added(i + 1, "row")),
  );
  render(<DiffView section={file} query="row" />);
  fireEvent.click(screen.getByRole("button", { name: "Next diff lines" }));
  const current = screen
    .getByRole("region")
    .querySelector("mark[aria-current=true]");
  expect(current?.textContent).toBe("row");
  expect(screen.getByText("501 of 501")).toBeInTheDocument();
});

function tabStops(region: HTMLElement) {
  return Array.from(region.querySelectorAll("button")).filter(
    (button) => button.tabIndex === 0,
  );
}

test.each([false, true])(
  "gutter has one stop and supports side and range navigation (split = %s)",
  (split) => {
    localStorage.setItem("ordiff.diff-display", JSON.stringify({ split }));
    const file = section([
      unchanged(1),
      removed(2, "old"),
      added(2, "new"),
      unchanged(3),
    ]);
    render(<DiffView section={file} />);
    const region = screen.getByRole("region");
    const before = gutter("before", 1);
    const announcements = screen.getAllByRole("status");
    expect(tabStops(region)).toEqual([before]);
    before.focus();
    fireEvent.keyDown(before, { key: "ArrowRight" });
    expect(gutter("after", 1)).toHaveFocus();
    fireEvent.keyDown(gutter("after", 1), { key: "ArrowDown", shiftKey: true });
    expect(gutter("after", 1)).toHaveAttribute("aria-pressed", "true");
    expect(gutter("after", 2)).toHaveFocus();
    expect(gutter("after", 2)).toHaveAttribute("aria-pressed", "true");
    expect(
      announcements.some((status) =>
        /selected after lines 1–2/i.test(status.textContent || ""),
      ),
    ).toBe(true);
    fireEvent.keyDown(gutter("after", 2), { key: "ArrowLeft" });
    expect(gutter("before", 2)).toHaveFocus();
    fireEvent.keyDown(gutter("before", 2), { key: "ArrowUp" });
    expect(before).toHaveFocus();
    expect(tabStops(region)).toEqual([before]);
    expect(
      screen.getByRole("link", { name: /skip to review controls/i }),
    ).toHaveAttribute("href", "#review-controls");
  },
);

test("large diffs retain line numbers and move keyboard focus to the next page", () => {
  const file = section(
    Array.from({ length: 1001 }, (_, i) => added(i + 1, `row ${i + 1}`)),
  );
  render(<DiffView section={file} />);
  expect(screen.queryByRole("button", { name: "Select after line 1001" })).toBeNull();
  const next = screen.getByRole("button", { name: "Next diff lines" });
  next.focus();
  fireEvent.click(next);
  expect(gutter("after", 501)).toHaveFocus();
  expect(tabStops(screen.getByRole("region"))).toEqual([gutter("after", 501)]);
});

test("returning to the section discards full-file-only selections", async () => {
  mockTextPages();
  render(
    <DiffView
      section={section([unchanged(1)], "full")}
      version="v1"
      onAddComment={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "View full file" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(
    await dialog.findByRole("button", { name: "Select after line 50" }),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Return to section" }));
  expect(
    screen.queryByRole("button", { name: "Comment on selected lines" }),
  ).toBeNull();
});

test("the full file dialog has its own single gutter stop across pages", async () => {
  mockTextPages();
  render(<DiffView section={section([unchanged(1)], "full")} version="v1" />);
  fireEvent.click(screen.getByRole("button", { name: "View full file" }));
  const dialog = screen.getByRole("dialog");
  const first = await within(dialog).findByRole("button", {
    name: "Select after line 1",
  });
  const active = () =>
    tabStops(dialog).filter((button) =>
      button.getAttribute("aria-label")?.startsWith("Select"),
    );
  expect(active().length).toBe(1);
  expect(active()[0]).toBe(first);
  fireEvent.click(first);
  expect(
    within(dialog).getByRole("group", { name: "Selected lines" }),
  ).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Next lines" }));
  expect(
    within(dialog).queryByRole("group", { name: "Selected lines" }),
  ).toBeNull();
  expect(
    await within(dialog).findByRole("button", {
      name: "Select after line 201",
    }),
  ).toHaveFocus();
  expect(active().length).toBe(1);
});
