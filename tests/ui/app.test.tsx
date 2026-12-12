import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { App } from "../../src/App";
import type { Workspace } from "../../src/types";
import { emitRevision, openRepositorySettings } from "./setup";

const repo: Workspace = {
  version: "git-v1",
  repo: {
    name: "real-repo",
    path: "/tmp/real-repo",
    branch: "main",
    source: "git",
  },
  groups: [],
  planStatus: "none",
  sections: [
    {
      id: "first",
      path: "run.ts",
      role: "Code",
      language: "TypeScript",
      symbol: "run",
      title: "Run status",
      lines: [
        {
          type: "add",
          old: null,
          new: 1,
          text: 'export const status = "failed";',
        },
      ],
    },
    {
      id: "second",
      path: "README.md",
      role: "Docs",
      language: "Markdown",
      title: "Guide",
      lines: [
        {
          type: "add",
          old: null,
          new: 1,
          text: '<script>alert("hello")</script>',
        },
      ],
    },
  ],
};
const config = {
  mcpServers: {
    ordiff: {
      command: "node",
      args: ["/ordiff/server/mcp.js"],
      env: { ORDIFF_URL: "http://127.0.0.1:5173" },
    },
  },
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  document.documentElement.dataset.theme = "light";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json({
        revision: 0,
        workspace: null,
        defaultPath: "/tmp/real-repo",
        mcpConfig: config,
      }),
    ),
  );
});
async function sample() {
  const view = render(<App />);
  await waitFor(() =>
    expect(
      screen.getByRole("textbox", { name: "Local repository" }),
    ).toHaveValue("/tmp/real-repo"),
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Try the sample review/ }),
  );
  await screen.findByRole("region", { name: /code diff$/ });
  return view;
}

test("welcome and review toolbar offer the text diff utility in a new tab", async () => {
  render(<App />);
  await screen.findByRole("textbox", { name: "Local repository" });
  const links = screen.getAllByRole("link", { name: /Text diff utility/ });
  expect(links).toHaveLength(2);
  for (const link of links) {
    expect(link).toHaveAttribute("href", "/tools/text-diff");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAccessibleName(/opens in a new tab/);
  }
  fireEvent.click(
    screen.getByRole("button", { name: /Try the sample review/ }),
  );
  expect(screen.getByRole("link", { name: /Text diff utility/ })).toBeVisible();
});

test("compact toolbar exposes the utility link inside More", async () => {
  toolbarWidth(640);
  await sample();
  expect(
    screen.queryByRole("link", { name: /Text diff utility/ }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  expect(
    screen.getByRole("link", { name: /Text diff utility/ }),
  ).toHaveAttribute("target", "_blank");
});

test("question mark opens the shortcut reference for reviewing and switching repositories", async () => {
  await sample();
  fireEvent.keyDown(document.body, { key: "?" });
  const help = within(
    screen.getByRole("dialog", { name: "Keyboard shortcuts" }),
  );
  expect(
    help.getByRole("row", { name: /Switch repository.*Shift.*K/ }),
  ).toBeVisible();
  expect(
    help.getByRole("row", { name: /Extend.*line selection.*Shift/ }),
  ).toBeVisible();
  expect(
    help.getByRole("row", { name: /Move between lines.*↑.*↓/ }),
  ).toBeVisible();
  expect(
    help.getByRole("row", { name: /Switch diff sides.*←.*→/ }),
  ).toBeVisible();
  expect(help.getByRole("row", { name: /Open.*match.*Enter/ })).toBeVisible();
  expect(
    help.getByRole("row", { name: /Close the switcher.*Esc/ }),
  ).toBeVisible();
  expect(help.getByText(/Ctrl on Windows and Linux/)).toBeVisible();
});

test("help keeps its contents during exit instead of collapsing to an empty sheet", async () => {
  await sample();
  fireEvent.click(
    screen.getByRole("button", { name: "Help and keyboard shortcuts" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  Object.defineProperty(dialog, "getAnimations", {
    value: () => [{ finished }],
  });
  fireEvent.click(screen.getByRole("button", { name: "Close help" }));
  expect(
    within(dialog).getByRole("heading", { name: "Keyboard shortcuts" }),
  ).toBeVisible();
  await act(async () => {
    finish();
    await finished;
  });
  await waitFor(() => expect(dialog).not.toHaveAttribute("open"));
});

// ResizeObserver supplies layout measurements that jsdom cannot calculate.
function toolbarWidth(initialWidth: number) {
  let notify: (width: number) => void = () => {};
  let observed: Element = document.body;
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = (width) =>
          callback(
            [
              {
                target: observed,
                contentRect: new DOMRect(0, 0, width - 34, 54),
                borderBoxSize: [{ inlineSize: width, blockSize: 56 }],
                contentBoxSize: [{ inlineSize: width - 34, blockSize: 54 }],
                devicePixelContentBoxSize: [
                  { inlineSize: width - 34, blockSize: 54 },
                ],
              },
            ],
            this,
          );
      }
      observe(target: Element) {
        observed = target;
        notify(initialWidth);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  return (width: number) => act(() => notify(width));
}

test("compact toolbar keeps primary actions visible and runs appearance actions from More", async () => {
  toolbarWidth(640);
  await sample();
  expect(screen.getByRole("button", { name: "Build prompt" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Feedback 0 comments" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Switch to dark appearance" }),
  ).not.toBeInTheDocument();
  const more = screen.getByRole("button", { name: "More actions" });
  fireEvent.click(more);
  fireEvent.click(
    screen.getByRole("button", { name: "Switch to dark appearance" }),
  );
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  expect(more).toHaveAttribute("aria-expanded", "false");
  expect(more).toHaveFocus();
});

test("toolbar measures the whole workspace rather than subtracting its own padding", async () => {
  toolbarWidth(740);
  await sample();
  expect(
    screen.queryByRole("button", { name: "More actions" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Connect agent" })).toBeVisible();
});

test("More dismisses with Escape and suppresses review shortcuts while open", async () => {
  toolbarWidth(640);
  await sample();
  const more = screen.getByRole("button", { name: "More actions" });
  fireEvent.click(more);
  const refresh = screen.getByRole("button", { name: "Refresh diff" });
  refresh.focus();
  fireEvent.keyDown(refresh, { key: "r" });
  expect(
    screen.getByRole("button", {
      name: "Review progress 0 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
  fireEvent.keyDown(refresh, { key: "Escape" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  expect(more).toHaveFocus();
});

test("More opens help and releases its popover before the dialog receives focus", async () => {
  toolbarWidth(640);
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Help and keyboard shortcuts" }),
  );
  expect(
    screen.getByRole("dialog", { name: "Keyboard shortcuts" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "More actions" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("widening the workspace dismisses More and makes its actions available inline", async () => {
  const resize = toolbarWidth(640);
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  resize(900);
  expect(
    screen.queryByRole("button", { name: "More actions" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Connect agent" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Switch to dark appearance" }),
  ).toBeVisible();
});

test("More closes when keyboard focus leaves its trigger and actions", async () => {
  toolbarWidth(640);
  await sample();
  const more = screen.getByRole("button", { name: "More actions" });
  fireEvent.click(more);
  const primary = screen.getByRole("button", { name: "Build prompt" });
  act(() => {
    more.focus();
    primary.focus();
  });
  expect(more).toHaveAttribute("aria-expanded", "false");
  expect(primary).toHaveFocus();
});

test("resizing an open prompt builder never places the feedback drawer above it", async () => {
  const media = Object.assign(new EventTarget(), {
    matches: true,
    media: "(min-width: 1280px)",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
  });
  const original = window.matchMedia;
  vi.stubGlobal("matchMedia", (query: string) =>
    query === media.media ? media : original(query),
  );
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "Feedback 0 comments" }));
  fireEvent.click(screen.getByRole("button", { name: "Build prompt" }));
  act(() => {
    media.matches = false;
    media.dispatchEvent(new Event("change"));
  });
  expect(
    screen.getByRole("dialog", { name: "Build your next prompt" }),
  ).toHaveAttribute("open");
  expect(document.getElementById("feedback-dialog")).not.toHaveAttribute(
    "open",
  );
});

test("editing a review note survives appearance updates without replacing the focused editor", async () => {
  await sample();
  fireEvent.click(screen.getByText("Notes & checklist"));
  const editor = screen.getByRole("textbox", { name: "Review note" });
  editor.focus();
  fireEvent.change(editor, { target: { value: "Check this contract." } });
  fireEvent.click(
    screen.getByRole("button", { name: "Switch to dark appearance" }),
  );
  expect(screen.getByRole("textbox", { name: "Review note" })).toBe(editor);
  expect(editor).toHaveFocus();
  expect(editor).toHaveValue("Check this contract.");
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
});

test("notes, checklist decisions, review progress, and appearance survive reopening the sample", async () => {
  const view = await sample();
  fireEvent.click(screen.getByText("Notes & checklist"));
  fireEvent.change(screen.getByRole("textbox", { name: "Review note" }), {
    target: { value: "Follow the status field." },
  });
  fireEvent.click(screen.getByLabelText("All terminal states are represented"));
  fireEvent.click(
    screen.getByRole("button", { name: "Switch to dark appearance" }),
  );
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  view.unmount();
  await sample();
  expect(
    screen.getByRole("button", {
      name: "Review progress 1 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: /Pipeline: pipeline\/serialize.ts/ }),
  );
  fireEvent.click(screen.getByText("Notes & checklist"));
  expect(screen.getByRole("textbox", { name: "Review note" })).toHaveValue(
    "Follow the status field.",
  );
  expect(
    screen.getByLabelText("All terminal states are represented"),
  ).toBeChecked();
  expect(document.documentElement.dataset.theme).toBe("dark");
});

test("mark reviewed follows every behavior and ungrouped section before showing completion", async () => {
  await sample();
  for (let index = 0; index < 8; index++)
    fireEvent.click(
      screen.getByRole("button", { name: /Mark reviewed & next/ }),
    );
  expect(
    screen.queryByRole("heading", { name: "All changes reviewed." }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: "Ungrouped changes" }),
  ).toBeInTheDocument();
  for (let index = 0; index < 2; index++)
    fireEvent.click(
      screen.getByRole("button", { name: /Mark reviewed & next/ }),
    );
  expect(
    screen.getByRole("heading", { name: "All changes reviewed." }),
  ).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: /View reviewed changes/ }),
  );
  expect(
    screen.getByRole("combobox", { name: "Filter review status" }),
  ).toHaveValue("reviewed");
  expect(
    within(
      screen.getByRole("navigation", { name: "Changed sections" }),
    ).getAllByRole("button"),
  ).toHaveLength(10);
});

test("keyboard navigation respects text editing and open dialogs", async () => {
  await sample();
  fireEvent.keyDown(document.body, { key: "j" });
  expect(
    screen.getByRole("region", { name: "ui/RunStatus.tsx code diff" }),
  ).toBeInTheDocument();
  fireEvent.keyDown(document.body, { key: "k" });
  expect(
    screen.getByRole("region", { name: "pipeline/serialize.ts code diff" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByText("Notes & checklist"));
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Review note" }), {
    key: "r",
  });
  expect(
    screen.getByRole("button", {
      name: "Review progress 0 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "Help and keyboard shortcuts" }),
  );
  fireEvent.keyDown(document.body, { key: "r" });
  expect(
    screen.getByRole("button", {
      name: "Review progress 0 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close help" }));
  fireEvent.keyDown(document.body, { key: "r" });
  expect(
    screen.getByRole("button", {
      name: "Review progress 1 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
});

test("search and review filters keep ungrouped changes accessible", async () => {
  await sample();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search all changes" }),
    { target: { value: "LOG_LEVEL" } },
  );
  expect(
    screen.getByRole("region", { name: ".env.example code diff" }),
  ).toBeInTheDocument();
  fireEvent.change(
    screen.getByRole("combobox", { name: "Filter review status" }),
    { target: { value: "reviewed" } },
  );
  expect(
    screen.getByRole("heading", { name: "No matching changes." }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show all changes" }));
  expect(
    screen.getByRole("heading", { name: "All changes" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Ungrouped changes/ }));
  expect(
    within(
      screen.getByRole("navigation", { name: "Changed sections" }),
    ).getAllByRole("button"),
  ).toHaveLength(2);
});

test("connects Git, retains it after a failed connection, shows MCP setup, and disconnects", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options?: RequestInit) => {
      if (url === "/api/repository")
        return JSON.parse(String(options?.body)).path === "/bad"
          ? json({ error: "Not a Git repository." }, 400)
          : json({ revision: 1, workspace: repo });
      if (url === "/api/disconnect")
        return json({ revision: 2, workspace: null });
      return json({
        revision: 0,
        workspace: null,
        defaultPath: "/tmp/real-repo",
        mcpConfig: config,
      });
    }),
  );
  render(<App />);
  await waitFor(() =>
    expect(
      screen.getByRole("textbox", { name: "Local repository" }),
    ).toHaveValue("/tmp/real-repo"),
  );
  fireEvent.click(screen.getByRole("button", { name: /Open repository/ }));
  await screen.findByRole("heading", { name: "All changes" });
  await openRepositorySettings();
  fireEvent.change(screen.getByRole("textbox", { name: "Repository path" }), {
    target: { value: "/bad" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
  expect(await screen.findByText("Not a Git repository.")).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "Close repository settings" }),
  );
  expect(
    screen.getByRole("region", { name: "run.ts code diff" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Connect agent" }));
  expect(
    screen.getByRole("textbox", { name: "MCP client configuration" }),
  ).toHaveValue(JSON.stringify(config, null, 2));
  fireEvent.click(screen.getByRole("button", { name: "Close agent setup" }));
  await openRepositorySettings();
  fireEvent.click(screen.getByRole("button", { name: "Close repository" }));
  expect(
    await screen.findByRole("heading", { name: /Follow the change/ }),
  ).toBeInTheDocument();
});

test("refreshing a changed diff resets old decisions and exposes a stale agent plan", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      json({
        revision: url === "/api/refresh" ? 2 : 1,
        workspace:
          url === "/api/refresh"
            ? { ...repo, version: "git-v2", planStatus: "stale" }
            : repo,
        mcpConfig: config,
      }),
    ),
  );
  render(<App />);
  await screen.findByRole("heading", { name: "All changes" });
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  expect(
    screen.getByRole("button", {
      name: "Review progress 1 / 2 sections reviewed",
    }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Review progress 0 / 2 sections reviewed",
      }),
    ).toBeInTheDocument(),
  );
  expect(
    screen.getByText(
      "Needs updating · The diff changed. Organize behaviors or ask your agent for a new review path.",
    ),
  ).toBeInTheDocument();
});

test("a revision notification accepts a new agent path without losing progress", async () => {
  vi.useFakeTimers();
  let proposed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json({
        revision: proposed ? 2 : 1,
        workspace: proposed
          ? {
              ...repo,
              planStatus: "current",
              groups: [
                {
                  id: "status",
                  title: "Expose failure",
                  description: "Follow the status.",
                  sections: ["first", "second"],
                  explanations: { first: "Start with the contract." },
                },
              ],
            }
          : repo,
      }),
    ),
  );
  try {
    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Mark reviewed & next/ }),
    );
    proposed = true;
    await act(async () => {
      emitRevision(2);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(
      screen.getByRole("heading", { name: "Expose failure" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("Explanation", { exact: true }));
    expect(screen.getByText("Start with the contract.")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Review progress 1 / 2 sections reviewed",
      }),
    ).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("context expansion stays with its section while navigating the review", async () => {
  await sample();
  const region = () =>
    screen.getByRole("region", { name: "pipeline/serialize.ts code diff" });
  expect(region()).not.toHaveTextContent("API_VERSION");
  fireEvent.click(
    screen.getByRole("button", { name: "Show surrounding context" }),
  );
  expect(region()).toHaveTextContent("API_VERSION");
  fireEvent.click(screen.getByRole("button", { name: "Next step" }));
  expect(
    screen.getByRole("button", { name: "Show surrounding context" }),
  ).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
  expect(region()).toHaveTextContent("API_VERSION");
});

test("a clean Git repository shows no changes rather than a completed review", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json({ revision: 1, workspace: { ...repo, sections: [] } }),
    ),
  );
  render(<App />);
  expect(
    await screen.findByRole("heading", { name: "No changes to review." }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "All changes reviewed." }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Mark reviewed/ }),
  ).not.toBeInTheDocument();
});

test("an older workspace response cannot overwrite a repository opened while it was loading", async () => {
  let finishLoad!: (value: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      url === "/api/repository"
        ? Promise.resolve(json({ revision: 1, workspace: repo }))
        : new Promise<Response>((resolve) => {
            finishLoad = resolve;
          }),
    ),
  );
  render(<App />);
  fireEvent.change(screen.getByRole("textbox", { name: "Local repository" }), {
    target: { value: "/tmp/real-repo" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Open repository/ }));
  await screen.findByRole("heading", { name: "All changes" });
  await act(async () => {
    finishLoad(json({ revision: 0, workspace: null, mcpConfig: config }));
  });
  expect(
    screen.getByRole("region", { name: "run.ts code diff" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Connect agent" }));
  expect(
    screen.getByRole("textbox", { name: "MCP client configuration" }),
  ).toHaveValue(JSON.stringify(config, null, 2));
});

test("opens progress saved by the original vanilla app without changing its storage format", async () => {
  localStorage.setItem("ordiff.appearance", "dark");
  localStorage.setItem(
    "ordiff.review.v2.demo",
    JSON.stringify({
      version: "pipeline-demo-v1",
      view: "behavior",
      groupId: "failure-status",
      activeId: "status-ui",
      reviewed: ["status-pipeline"],
      notes: { "status-ui": "Saved before the React migration." },
      checks: { "status-ui": [0] },
      theme: "dark",
      query: "",
      filter: "all",
      revisit: false,
    }),
  );
  await sample();
  expect(
    screen.getByRole("region", { name: "ui/RunStatus.tsx code diff" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", {
      name: "Review progress 1 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByText("Notes & checklist"));
  expect(screen.getByRole("textbox", { name: "Review note" })).toHaveValue(
    "Saved before the React migration.",
  );
  expect(
    screen.getByLabelText("Failure is distinct from running"),
  ).toBeChecked();
  expect(document.documentElement.dataset.theme).toBe("dark");
});

test("reviewing still works when browser storage is unavailable", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage disabled");
  });
  await sample();
  fireEvent.click(screen.getByText("Notes & checklist"));
  fireEvent.change(screen.getByRole("textbox", { name: "Review note" }), {
    target: { value: "Session-only note." },
  });
  expect(
    screen.getByText("Available for this session only."),
  ).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Review note" })).toHaveValue(
    "Session-only note.",
  );
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  expect(
    screen.getByRole("button", {
      name: "Review progress 1 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
});

test("collapsing the sidebar keeps the review and search intact and remembers the layout", async () => {
  const view = await sample();
  const toggle = screen.getByRole("button", { name: "Collapse sidebar" });
  const navigation = screen.getByRole("complementary", { name: "Review navigation" });
  expect(toggle).toHaveAttribute("aria-controls", navigation.id);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  const search = screen.getByRole("searchbox", { name: "Search all changes" });
  fireEvent.change(search, { target: { value: "LOG_LEVEL" } });
  const diff = screen.getByRole("region", { name: ".env.example code diff" });

  toggle.focus();
  fireEvent.click(toggle);
  expect(toggle).toHaveAccessibleName("Expand sidebar");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle).toHaveFocus();
  expect(navigation).toHaveAttribute("inert");
  expect(screen.queryByRole("searchbox", { name: "Search all changes" })).toBeNull();
  expect(diff).toBeVisible();
  fireEvent.click(toggle);
  expect(search).toHaveValue("LOG_LEVEL");
  expect(navigation).not.toHaveAttribute("inert");
  fireEvent.click(toggle);
  view.unmount();

  await sample();
  expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  fireEvent.keyDown(document.body, { key: "k", metaKey: true });
  expect(screen.getByRole("searchbox", { name: "Search all changes" })).toHaveFocus();
  expect(screen.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
});

test("the sidebar shortcut respects editors and keeps the feedback panel open", async () => {
  const original = window.matchMedia;
  vi.stubGlobal("matchMedia", (query: string) =>
    query === "(min-width: 1280px)" ? { ...original(query), matches: true } : original(query),
  );
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "Feedback 0 comments" }));
  const toggle = screen.getByRole("button", { name: "Collapse sidebar" });
  const search = screen.getByRole("searchbox", { name: "Search all changes" });
  fireEvent.keyDown(search, { key: "b", metaKey: true });
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  const changes = screen.getByRole("button", { name: /All changes/ });
  changes.focus();
  fireEvent.keyDown(changes, { key: "b", metaKey: true });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle).toHaveFocus();
  expect(screen.getByRole("complementary", { name: "Review feedback" })).toBeVisible();
  fireEvent.keyDown(toggle, { key: "b", ctrlKey: true });
  expect(toggle).toHaveAttribute("aria-expanded", "true");
});

test("mobile navigation opens independently of the collapsed desktop sidebar", async () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  const original = window.matchMedia;
  vi.stubGlobal("matchMedia", (query: string) =>
    query === "(max-width: 1023px)" ? media : original(query),
  );
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  act(() => {
    media.matches = true;
    media.dispatchEvent(new Event("change"));
  });
  fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
  expect(screen.getByRole("dialog", { name: "Review navigation" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close navigation" }));
  fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
  expect(screen.getByRole("searchbox", { name: "Search all changes" })).toHaveFocus();
  act(() => {
    media.matches = false;
    media.dispatchEvent(new Event("change"));
  });
  expect(screen.queryByRole("dialog", { name: "Review navigation" })).toBeNull();
  expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
});

test("mobile search opens even when the shortcut arrives before the viewport change event", async () => {
  let matches = false;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return matches;
    },
    addEventListener: (_event: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_event: string, listener: () => void) =>
      listeners.delete(listener),
  }));
  await sample();
  matches = true;
  fireEvent.keyDown(document.body, { key: "k", metaKey: true });
  act(() => {
    for (const listener of listeners) listener();
  });
  expect(
    screen.getByRole("dialog", { name: "Review navigation" }),
  ).toBeVisible();
  expect(
    screen.getByRole("searchbox", { name: "Search all changes" }),
  ).toHaveFocus();
});

test("all section navigation stays in the sidebar and distinguishes hunks in the same file", async () => {
  await sample();
  fireEvent.click(screen.getByRole("button", { name: /All changes/ }));
  const navigation = within(
    screen.getByRole("complementary", { name: "Review navigation" }),
  );
  const sections = within(
    navigation.getByRole("navigation", { name: "Changed sections" }),
  );
  const status = sections.getByRole("button", {
    name: /ui\/RunStatus.tsx.*RunStatus/,
  });
  const actions = sections.getByRole("button", {
    name: /ui\/RunStatus.tsx.*RunActions/,
  });
  expect(status).not.toBe(actions);
  fireEvent.click(actions);
  expect(
    screen.getByRole("region", { name: "ui/RunStatus.tsx code diff" }),
  ).toHaveTextContent("Retry run");
  expect(actions).toHaveAttribute("aria-current", "true");
});

test("agent context starts collapsed and closes when moving to another section", async () => {
  await sample();
  const context = screen
    .getByText("Explanation", { exact: true })
    .closest("details")!;
  expect(context.open).toBe(false);
  fireEvent.click(screen.getByText("Explanation", { exact: true }));
  expect(context.open).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Next step" }));
  expect(
    screen.getByText("Explanation", { exact: true }).closest("details"),
  ).not.toHaveAttribute("open");
});

test("continuing from reviewed code advances without reversing the review decision", async () => {
  await sample();
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
  fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
  expect(
    screen.getByRole("button", {
      name: "Review progress 1 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "ui/RunStatus.tsx code diff" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark unreviewed" }));
  expect(
    screen.getByRole("button", {
      name: "Review progress 0 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
});

test("holding the review shortcut does not mark additional sections", async () => {
  await sample();
  fireEvent.keyDown(document.body, { key: "r" });
  fireEvent.keyDown(document.body, { key: "r", repeat: true });
  expect(
    screen.getByRole("button", {
      name: "Review progress 1 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
});

test("undo restores the marked section and preserves notes written after marking", async () => {
  await sample();
  fireEvent.click(screen.getByText("Notes & checklist"));
  fireEvent.click(screen.getByLabelText("All terminal states are represented"));
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  fireEvent.click(screen.getByText("Notes & checklist"));
  fireEvent.change(screen.getByRole("textbox", { name: "Review note" }), {
    target: { value: "Keep this later note." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(
    screen.getByRole("region", { name: "pipeline/serialize.ts code diff" }),
  ).toHaveFocus();
  expect(
    screen.getByRole("button", {
      name: "Review progress 0 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByText("Notes & checklist"));
  expect(
    screen.getByLabelText("All terminal states are represented"),
  ).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Next step" }));
  fireEvent.click(screen.getByText("Notes & checklist"));
  expect(screen.getByRole("textbox", { name: "Review note" })).toHaveValue(
    "Keep this later note.",
  );
  expect(
    screen.queryByRole("button", { name: "Undo" }),
  ).not.toBeInTheDocument();
});

test("undo expires six seconds after the most recent mark", async () => {
  await sample();
  vi.useFakeTimers();
  try {
    fireEvent.click(
      screen.getByRole("button", { name: /Mark reviewed & next/ }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Mark reviewed & next/ }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(
      screen.queryByRole("button", { name: "Undo" }),
    ).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("undo is invalidated when refreshing to a different diff", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      json({
        revision: url === "/api/refresh" ? 2 : 1,
        workspace:
          url === "/api/refresh" ? { ...repo, version: "git-v2" } : repo,
      }),
    ),
  );
  render(<App />);
  await screen.findByRole("heading", { name: "All changes" });
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Undo" }),
    ).not.toBeInTheDocument(),
  );
  expect(
    screen.getByRole("button", {
      name: "Review progress 0 / 2 sections reviewed",
    }),
  ).toBeInTheDocument();
});

test("continuing from search reveals the next pending section outside the search results", async () => {
  await sample();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search all changes" }),
    { target: { value: "LOG_LEVEL" } },
  );
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  expect(
    screen.getByRole("region", { name: "README.md code diff" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("searchbox", { name: "Search all changes" }),
  ).toHaveValue("");
});

test("undo after completion restores only the last mark and revisiting keeps completion intact", async () => {
  await sample();
  for (let index = 0; index < 10; index++)
    fireEvent.click(
      screen.getByRole("button", { name: /Mark reviewed & next/ }),
    );
  expect(
    screen.getByRole("heading", { name: "All changes reviewed." }),
  ).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(
    screen.getByRole("button", {
      name: "Review progress 9 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "README.md code diff" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  fireEvent.click(
    screen.getByRole("button", { name: /View reviewed changes/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
  expect(
    screen.getByRole("dialog", { name: "All changes reviewed." }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", {
      name: "Review progress 10 / 10 sections reviewed",
    }),
  ).toBeInTheDocument();
});

test("changing repositories expires undo even when their diff version matches", async () => {
  const another = {
    ...repo,
    repo: { ...repo.repo, path: "/tmp/another-repo", name: "another-repo" },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      json({
        revision: url === "/api/repository" ? 2 : 1,
        workspace: url === "/api/repository" ? another : repo,
      }),
    ),
  );
  render(<App />);
  await screen.findByRole("heading", { name: "All changes" });
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  await openRepositorySettings();
  fireEvent.change(screen.getByRole("textbox", { name: "Repository path" }), {
    target: { value: "/tmp/another-repo" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Undo" }),
    ).not.toBeInTheDocument(),
  );
  expect(
    screen.getByRole("button", {
      name: "Review progress 0 / 2 sections reviewed",
    }),
  ).toBeInTheDocument();
});

test("undo still reveals its section after an agent replaces the behavior groups", async () => {
  let proposed = false;
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json({
        revision: proposed ? 2 : 1,
        workspace: {
          ...repo,
          planStatus: "current",
          groups: [
            {
              id: proposed ? "new-plan" : "old-plan",
              title: proposed ? "Replacement behavior" : "Original behavior",
              description: "Inspect the status.",
              sections: ["first", "second"],
            },
          ],
        },
      }),
    ),
  );
  try {
    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Mark reviewed & next/ }),
    );
    proposed = true;
    await act(async () => {
      emitRevision(2);
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(
      screen.getByRole("region", { name: "run.ts code diff" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Replacement behavior" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Review progress 0 / 2 sections reviewed",
      }),
    ).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("deferring a search result advances visibly and Undo restores the search and status", async () => {
  await sample();
  const search = screen.getByRole("searchbox", { name: "Search all changes" });
  fireEvent.change(search, { target: { value: "pipeline/serialize.ts" } });
  fireEvent.click(screen.getByRole("button", { name: /Defer & next/ }));
  expect(
    screen.getByRole("region", { name: "ui/RunStatus.tsx code diff" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Section deferred.")).toBeInTheDocument();
  expect(search).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(search).toHaveValue("pipeline/serialize.ts");
  expect(
    screen.getByRole("region", { name: "pipeline/serialize.ts code diff" }),
  ).toBeInTheDocument();
  expect(
    within(screen.getByLabelText("Review controls")).getByText("Needs review"),
  ).toBeInTheDocument();
});

test("a file filter cannot hide the next decision and Undo restores the filter", async () => {
  await sample();
  fireEvent.click(screen.getByText("Filter changes"));
  const file = screen.getByRole("combobox", { name: "File" });
  fireEvent.change(file, { target: { value: "pipeline/serialize.ts" } });
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  expect(file).toHaveValue("");
  expect(
    screen.getByRole("region", { name: "ui/RunStatus.tsx code diff" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(file).toHaveValue("pipeline/serialize.ts");
  expect(
    screen.getByRole("region", { name: "pipeline/serialize.ts code diff" }),
  ).toBeInTheDocument();
});

test("a cycle dialog prevents shortcuts from acting on the review behind it", async () => {
  await sample();
  fireEvent.click(
    screen.getByRole("button", { name: "Explore a review cycle" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Example review cycle" });
  for (const key of ["r", "j", "d"]) fireEvent.keyDown(dialog, { key });
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(
    screen.getByRole("region", { name: "pipeline/serialize.ts code diff" }),
  ).toBeInTheDocument();
});

test("shortcuts ignore repeated defer and searches without results", async () => {
  await sample();
  fireEvent.keyDown(document.body, { key: "d", repeat: true });
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search all changes" }),
    {
      target: { value: "no-results-for-this-string" },
    },
  );
  for (const key of ["r", "d"]) fireEvent.keyDown(document.body, { key });
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(
    screen.getByRole("button", { name: /Review progress 0 \/ 10/ }),
  ).toBeInTheDocument();
});

function cycleWorkspace(): Workspace {
  return {
    ...repo,
    repositoryId: "repo",
    comparisonId: "cmp",
    cycle: {
      latestSnapshotId: "v2",
      pass: {
        id: "p1",
        snapshotId: repo.version,
        previousPassId: null,
        createdAt: "",
        decisions: {},
        checks: {},
        planRevision: 0,
        groups: [],
        planHistory: [],
      },
      feedback: { comments: [], general: "", revision: 0 },
      changes: { matches: {}, removed: [] },
      history: [],
      previousDecisions: {},
      proposals: [],
      reports: [],
      batches: [],
      storage: { bytes: 0, snapshots: 1 },
    },
  };
}

test("storage pressure keeps the saved review open and offers cleanup and a non-activating retry", async () => {
  const workspace = cycleWorkspace();
  const cycle = workspace.cycle!;
  cycle.latestSnapshotId = workspace.version;
  cycle.storage = {
    ...cycle.storage,
    snapshots: 2,
    warning: "Changes exceed the local storage limit. Clear historical source.",
  };
  let revision = 1;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (
      url === "/api/cycle" &&
      JSON.parse(String(options?.body)).action === "storage.clear"
    ) {
      cycle.storage.snapshots = 1;
      revision++;
    }
    if (url === "/api/comparisons/cmp/capture") {
      if (cycle.storage.snapshots > 1)
        return json({ error: "Not enough space yet." }, 413);
      delete cycle.storage.warning;
      cycle.latestSnapshotId = "v2";
      return json({ revision: ++revision, snapshot: { version: "v2" } });
    }
    return json({ revision, workspace });
  });
  render(<App />);
  await screen.findByRole("region", { name: "run.ts code diff" });
  expect(screen.getByRole("alert")).toHaveTextContent(/storage limit/);
  fireEvent.click(screen.getByRole("button", { name: "Manage storage" }));
  const dialog = within(screen.getByRole("dialog", { name: "Review storage" }));
  fireEvent.click(dialog.getByRole("button", { name: "Retry scan" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    "Not enough space yet.",
  );
  fireEvent.click(
    dialog.getByRole("button", { name: "Clear historical source" }),
  );
  await dialog.findByText(/1 retained snapshot/);
  fireEvent.click(dialog.getByRole("button", { name: "Retry scan" }));
  await screen.findByRole("button", { name: "Review update" });
  expect(screen.queryByText(/storage limit/)).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "run.ts code diff" }),
  ).toBeInTheDocument();
});

test("an oversized first capture leaves the chooser open with recovery guidance", async () => {
  vi.mocked(fetch).mockImplementation(async () =>
    json({
      revision: 0,
      workspace: null,
      restoreError: "Changes exceed the local storage limit.",
    }),
  );
  render(<App />);
  expect(await screen.findByText(/storage limit/)).toHaveAttribute(
    "role",
    "alert",
  );
  expect(
    screen.getByRole("textbox", { name: "Local repository" }),
  ).toBeEnabled();
});

test("review update failures are visible next to the action", async () => {
  const workspace = cycleWorkspace();
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).endsWith("/activate")
      ? json({ error: "This snapshot is unavailable." }, 410)
      : json({ revision: 1, workspace }),
  );
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Review update" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This snapshot is unavailable.",
  );
});

test("a defer note belongs to its current section", async () => {
  await sample();
  fireEvent.click(screen.getByText("Defer note"));
  const reason = () =>
    screen.getByRole("textbox", { name: "Reason to revisit" });
  fireEvent.change(reason(), { target: { value: "Check the serializer" } });
  fireEvent.click(screen.getByRole("button", { name: "Next step" }));
  expect(
    screen.queryByRole("textbox", { name: "Reason to revisit" }),
  ).toBeNull();
  fireEvent.click(screen.getByText("Defer note"));
  expect(reason()).toHaveValue("");
});

test("a saved defer reason can be read and is restored when undoing a review", async () => {
  const workspace = cycleWorkspace();
  const decisions = workspace.cycle!.pass.decisions;
  const note = "Check this after the release.";
  decisions.first = { status: "deferred", revision: 1, note };
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (url === "/api/cycle") {
      const { input } = JSON.parse(String(options?.body));
      decisions.first = {
        status: input.status,
        note: input.note,
        revision: decisions.first.revision + 1,
      };
    }
    return json({ revision: decisions.first.revision, workspace });
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Defer note" }));
  expect(
    screen.getByRole("textbox", { name: "Reason to revisit" }),
  ).toHaveValue(note);
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  await waitFor(() => expect(decisions.first.status).toBe("reviewed"));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(decisions.first.status).toBe("deferred"));
  expect(decisions.first.note).toBe(note);
});

test("global search keeps the selected ungrouped section after same-pass updates", async () => {
  const workspace = cycleWorkspace();
  workspace.groups = [
    { id: "group", title: "Group", description: "", sections: ["first"] },
  ];
  let revision = 1;
  vi.mocked(fetch).mockImplementation(async () =>
    json({ revision, workspace }),
  );
  render(<App />);
  await screen.findByRole("region", { name: "run.ts code diff" });
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search all changes" }),
    { target: { value: "." } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Next step" }));
  const selected = () =>
    screen.queryByRole("region", { name: "README.md code diff" });
  expect(selected()).toBeInTheDocument();
  await act(async () => emitRevision(++revision));
  expect(selected()).toBeInTheDocument();
});

test("scan failures notify only the affected checkout without refetching its diff", async () => {
  const workspace = cycleWorkspace();
  vi.mocked(fetch).mockImplementation(async () =>
    json({ revision: 1, workspace }),
  );
  render(<App />);
  await screen.findByRole("region", { name: "run.ts code diff" });
  const count = vi.mocked(fetch).mock.calls.length;
  const failure = {
    type: "scan-failed",
    repositoryId: "repo",
    comparisonId: "cmp",
  };
  await act(async () =>
    emitRevision(1, { ...failure, comparisonId: "elsewhere" }),
  );
  expect(screen.queryByText(/Automatic change detection/)).toBeNull();
  await act(async () => emitRevision(1, failure));
  expect(screen.getByText(/Automatic change detection/)).toHaveTextContent(
    /Refresh diff/,
  );
  expect(fetch).toHaveBeenCalledTimes(count);
});

test("feedback presents the save status once", async () => {
  const workspace = cycleWorkspace();
  vi.mocked(fetch).mockImplementation(async () =>
    json({ revision: 1, workspace }),
  );
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: /Feedback 0 comments/ }),
  );
  const panel = screen.getByRole("dialog", { name: "Review feedback" });
  expect(within(panel).getAllByText("Saved locally")).toHaveLength(1);
});

test("the first visit previews a real change and skips the empty history", async () => {
  render(<App />);
  await screen.findByRole("button", { name: "Browse folders" });
  expect(
    screen.queryByText("Repositories you open will appear here."),
  ).toBeNull();
  const preview = screen.getByRole("button", { name: /Try the sample review 3 behaviors · 10 sections/ });
  expect(preview).toHaveTextContent("pipeline/serialize.ts");
  expect(preview).toHaveTextContent("status: run.state");
  fireEvent.click(preview);
  expect(
    await screen.findByRole("region", {
      name: "pipeline/serialize.ts code diff",
    }),
  ).toBeVisible();
});

test("a guided path shows where each step leads without changing review decisions", async () => {
  await sample();
  const path = within(
    screen.getByRole("navigation", { name: "Current review path" }),
  );
  const ui = path.getByRole("button", { name: /Step 2.*RunStatus.tsx/ });
  fireEvent.click(ui);
  expect(ui).toHaveAttribute("aria-current", "step");
  expect(
    screen.getByRole("region", { name: "ui/RunStatus.tsx code diff" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: /Review progress 0 \/ 10/ }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Defer & next/ }));
  fireEvent.click(screen.getByRole("button", { name: /Needs another look/ }));
  expect(
    screen.getByRole("heading", { name: "Needs another look" }),
  ).toBeVisible();
  expect(
    screen.getByRole("region", { name: "ui/RunStatus.tsx code diff" }),
  ).toBeVisible();
});

test("unguided reviews avoid duplicate scopes and show a clear way out of active filters", async () => {
  vi.mocked(fetch).mockImplementation(async () =>
    json({ revision: 1, workspace: repo }),
  );
  render(<App />);
  await screen.findByRole("heading", { name: "All changes" });
  expect(
    screen.queryByRole("button", { name: /Ungrouped changes/ }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /Behaviors/ })).toBeNull();
  fireEvent.click(screen.getByText("Filter changes"));
  fireEvent.change(screen.getByRole("combobox", { name: "File" }), {
    target: { value: "README.md" },
  });
  fireEvent.click(screen.getByText("Filter changes"));
  const filters = within(screen.getByRole("group", { name: "Active filters" }));
  expect(filters.getByText("README.md")).toBeVisible();
  fireEvent.click(filters.getByRole("button", { name: "Clear filters" }));
  expect(screen.queryByRole("group", { name: "Active filters" })).toBeNull();
  expect(
    screen.getByRole("button", { name: /Code: run.ts/ }),
  ).toBeInTheDocument();
});

test("an empty deferred queue explains how to populate it and return to work", async () => {
  await sample();
  fireEvent.click(screen.getByRole("button", { name: /Needs another look/ }));
  expect(
    screen.getByRole("heading", { name: "No deferred sections" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show all changes" }));
  expect(screen.getByRole("heading", { name: "All changes" })).toBeVisible();
});

test("Git hunk headers are presented as readable line ranges and names", async () => {
  const workspace = {
    ...repo,
    sections: repo.sections.map((section, i) => ({
      ...section,
      symbol: i ? "@@ -1 +1 @@ function run()" : "@@ -0,0 +1 @@",
    })),
  };
  vi.mocked(fetch).mockImplementation(async () =>
    json({ revision: 1, workspace }),
  );
  render(<App />);
  await screen.findByRole("region", { name: "run.ts code diff" });
  expect(screen.queryByText(/@@/)).toBeNull();
  expect(screen.getByText("Line 1")).toBeVisible();
  expect(screen.getByText("function run()")).toBeVisible();
});

test("returning to a deferred section shows why it was set aside", async () => {
  await sample();
  fireEvent.click(screen.getByRole("button", { name: "Defer note" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Reason to revisit" }), {
    target: { value: "Check how the API reports a timeout." },
  });
  fireEvent.click(screen.getByRole("button", { name: /Defer & next/ }));
  expect(screen.queryByText("Check how the API reports a timeout.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Needs another look/ }));
  expect(
    screen.getByText("Check how the API reports a timeout."),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Mark reviewed & next/ }));
  expect(screen.queryByText("Check how the API reports a timeout.")).toBeNull();
});

test("organizing a first behavior focuses its editable title and helps choose a section", async () => {
  const workspace = cycleWorkspace();
  vi.mocked(fetch).mockImplementation(async () =>
    json({ revision: 1, workspace }),
  );
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Organize behaviors" }),
  );
  const dialog = within(
    screen.getByRole("dialog", { name: "Organize behaviors" }),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Add behavior" }));
  const title = dialog.getByRole("textbox", { name: "Behavior title" });
  expect(title).toHaveFocus();
  expect(dialog.getByText("Choose the first section to review.")).toBeVisible();
  fireEvent.change(dialog.getByRole("combobox", { name: "Add section" }), {
    target: { value: repo.sections[0].id },
  });
  expect(dialog.queryByText("Choose the first section to review.")).toBeNull();
  expect(dialog.getByText("run.ts")).toBeVisible();
});

test("voice control can address review actions by their visible labels and line ranges", async () => {
  await sample();
  expect(screen.getByRole("button", { name: /Pipeline: pipeline\/serialize.ts/ }))
    .toHaveAccessibleName(/serialize\.ts serializeRun L14–20/);
  expect(screen.getByRole("button", { name: /Review progress 0 \/ 10/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /Feedback 0 comments/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /Defer & next/ }))
    .toHaveAttribute("aria-keyshortcuts", "D");
});

test("unified diff symbols have an accessible change type, including unchanged lines", async () => {
  await sample();
  const diff = within(screen.getByRole("region", { name: /code diff$/ }));
  expect(diff.getAllByRole("img", { name: "Added" })).toHaveLength(2);
  expect(diff.getByRole("img", { name: "Removed" })).toBeInTheDocument();
  expect(diff.getAllByRole("img", { name: "Unchanged" }).length).toBeGreaterThan(0);
});
