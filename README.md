# Ordiff

Review one behavior at a time, across files.

Get [Ordiff 0.5.0](https://github.com/Pittawat2542/ordiff/releases/tag/v0.5.0) for Apple Silicon or build from source. Read the [release notes](CHANGELOG.md) and [upgrade and rollback steps](docs/desktop.md#upgrade-from-040-and-roll-back) before updating an existing installation.

Ordiff is a local Git review workspace. Open a checkout, inspect working changes, branch comparisons, or two commits, and optionally connect an agent through MCP to organize the changed hunks into an ordered reading path. Review decisions stay with you.

![Ordiff's sample review connects a pipeline change to its UI, tests and docs. The expanded explanation describes the status and error fields in the diff.](docs/images/review-workspace.png)

## Start here

- [Run Ordiff](#run-locally) on macOS or in a browser.
- [Choose a comparison](#choose-a-comparison) and [review changes](#review-changes) in your checkout.
- [Build a feedback prompt](#turn-feedback-into-prompts) or [connect an agent](docs/mcp.md).
- [Develop and test Ordiff](docs/development.md) or [prepare a release](docs/releases.md).

## Run locally

### macOS desktop app

The Mac app requires Apple Silicon, macOS 14 or later and Git. The 0.5.0 ZIP is ad-hoc signed and has no Apple notarization. Gatekeeper may block the download. To build and verify a local copy, run the following commands in the checkout.

```sh
npm ci
npm run desktop:build
npm run desktop:verify
```

Building requires Node.js 22.13 or later, Rust 1.95 through rustup and Apple's Command Line Tools (`xcode-select --install`). The first build downloads a checksum-verified official Node runtime and Rust dependencies. The installed app includes Node and runs without Terminal, Homebrew Node, or this checkout. Git must remain installed. Local builds are ad-hoc signed. A downloaded app may be blocked by macOS.

For a first install, run `npm run desktop:install`. **Upgrading from 0.4.0?** Quit Ordiff and its MCP clients and [back up the data directory and local drafts](docs/desktop.md#upgrade-from-040-and-roll-back) first. The installer verifies a staged copy and prints the location of your previous app. Keep that bundle and the matching data backup until you have checked your work after relaunch.

Open **Ordiff** from Spotlight or `~/Applications/Ordiff.app`. Choose **Options → Keep in Dock** from its Dock icon to pin it. Closing the last Ordiff window or choosing **Quit** stops its backend; minimizing keeps the app available to MCP while pausing UI subscriptions. Downloads save to your Downloads folder with unique filenames.

The desktop app stores its data separately from browser development. Updates are manual. See [desktop architecture and verification](docs/desktop.md).

### Browser development

Requires **Node.js 22.13 or later** and **Git**.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). The interface and local API share one Vite process. Choose **Browse folders**, enter a repository's local path, or choose **Try the sample review** to explore the workflow without connecting a checkout. Paths beginning with `~/` are supported.

### Try a review without a repository

1. Choose **Try the sample review** on the welcome screen.
2. Open a behavior and follow its steps across files. Mark one section reviewed and defer another. Look for the deferred section under **Needs another look**.
3. Add a section comment and choose **Build prompt** to see how the comment and its code reference appear together. Sample feedback stays in this browser or WebView.
4. Choose **Explore a review cycle** in the sample toolbar for a separate walkthrough with two passes, a deferred section, addressed line feedback and a proposed plan.

## Open and switch repositories

**Browse folders** opens the native macOS folder picker in the desktop app. In the browser, navigate local folders with breadcrumbs, **Up**, **Home**, or a folder path, then choose **Open this folder**. Enable **Show hidden folders** when needed. Selecting a subfolder opens its Git repository root; Git worktrees are supported.

Click the repository name or press **⌘/Ctrl+Shift+K** to open the dropdown beneath the repository name. Search by name, branch, or path, then use the arrow keys and Enter to open a result. Each worktree has its own entry. A badge counts checkouts with updates, and incoming plans and feedback reports appear first in the switcher. Opening a row resumes its comparison, review pass, hunk, and draft. **Open update** opens a newer captured snapshot. Choose **Manage repositories…** to add a checkout or remove a recent entry.

## Choose a comparison

Open the comparison menu beside **Pass** in a repository review. Choose a mode, fill in any revision fields and select **Open comparison**. Ordiff reads Git without staging, committing, discarding or editing files.

| To review | Choose | What appears in the diff |
| --- | --- | --- |
| Local edits before committing | **Working changes** | The combined result of staged, unstaged and non-ignored untracked changes against `HEAD`. Repositories without a first commit work too. |
| Work on a feature branch | **Branch changes since merge-base** | From the common ancestor of **Base branch** and **Head branch** to the head branch tip. For example, use `main` as base and `feature` as head to exclude changes made only on `main` since the branches diverged. |
| Two specific revisions | **Between commits** | From **Before commit** to **After commit**. Use commit IDs to keep the endpoints fixed as branches advance. |

Both branch and commit comparisons exclude uncommitted edits. Ordiff uses local history and never fetches. If a remote branch is missing, fetch it in your Git client first. If Git finds no common ancestor or multiple merge bases, choose **Between commits** and supply the endpoints directly.

## Review changes

1. Browse **All changes**, use **Organize behaviors** to group sections yourself, or connect an agent to propose a reading order. A behavior can span pipeline code, its UI consumer, tests, and documentation. Different hunks in one file remain independently reviewable.
2. Use the navigation panel to select a section. Global search finds filenames and code across the whole diff; the status filter works in both browsing and search. **Ungrouped changes** keeps sections outside the agent's plan visible.
3. Use **Explanation** to read why the current section matters. Follow the steps above the diff to see how a change connects to other files. Under **Comment on**, choose **File** or **Section**. The review note below the diff also joins your feedback.
4. Select **Mark reviewed & next** to record progress and find the next unreviewed section, including ungrouped changes. A reviewed section shows **Continue**; **Mark unreviewed** is a separate action.
5. Use **Build prompt** to turn your feedback into your agent's next task, during or after review. When every section is reviewed, the completion screen also offers reviewed changes, a refresh, or a new pass through the same diff. A clean repository has its own empty state and still supports general instructions.

**Undo** restores the latest mark and its previous location for six seconds. Another mark, a repository change, or a diff-version change expires it. Notes and checklist decisions are preserved by Undo.

When a file becomes executable or changes type, **File mode** shows the Git modes alongside its content. A symbolic link shows its target text without opening the destination. **No newline at end of file** marks the affected original or updated line. The marker has no line number of its own. A mode, target or final-newline change can require a new review pass.

Use **J / K** for next / previous section, **R** to mark reviewed or continue, **D** to defer, **⌘ K / Ctrl K** to search, and **?** for help. Both appearances use orange accents and locally bundled IBM Plex fonts.

Click the sidebar button beside the repository name or press **⌘/Ctrl+B** to hide or show navigation on desktop. Ordiff remembers your choice. Searching with **⌘/Ctrl+K** reopens the sidebar. Below 1024px, navigation opens in a drawer without changing your desktop layout.

## Complete review cycles

![Ordiff's sample review-cycle walkthrough showing the current pass, a deferred section, and addressed line feedback awaiting human verification.](docs/images/review-cycle.png)

A snapshot captures the diff at one point in time. A pass records your decisions on that snapshot. While a review is visible, Ordiff checks for changes. Choose **Changes available → Review update** to activate the new snapshot and start a fresh pass. Refreshing unchanged contents preserves your progress.

Open **Pass · History** to revisit an earlier pass. **Since previous pass** shows added, modified, unchanged, and removed sections. Every new pass requires confirmation, including **Previously reviewed · Reconfirm** sections.

Use the note button beside **Defer & next** to add an optional reason. Deferring puts the section in **Needs another look** without marking it reviewed. When the next section falls outside your filters, Ordiff clears them to show it. **Undo** restores the previous decision, reason and filters.

### Inspect and comment on lines

**Diff display** offers unified/split, wrapping, word highlighting, and display-only whitespace hiding. Expand source context by 20 lines or open a paginated full file with Before/After selection. Click a line gutter, then Shift-click to select a range and add precise feedback. Captured quotes remain available when historical source expires.

Tab into the line numbers once per diff. Use **↑** and **↓** to move between lines, **←** and **→** to change sides, and **Shift + ↑/↓** to extend the selection. Choose **Skip to review controls** to bypass the code. Search combines file, behavior, feedback, review-state, and pass-change filters. Within a section, you can navigate the first 20,000 matches. Ordiff highlights up to 128 matches at a time.

## Turn feedback into prompts

The **Feedback** panel holds multiple file and section comments, with **Change**, **Keep**, and **Note** labels to distinguish requests, things to preserve, and context. Text autosaves as you type. The panel sits beside the diff on wide screens and opens in a drawer below 1280px. **General instructions** holds direction for the whole task.

Choose **Build prompt** to select files. Open and addressed comments are included by default. Choose **Include resolved feedback** to add resolved comments. General instructions have their own checkbox. Check the preview for the exact wording and references you want to share.

**Copy prompt** leaves the builder open so you can select another batch. **Download Markdown** saves the same selected prompt. If clipboard access fails, use **Select prompt text** to copy manually. No AI service or agent connection is needed to generate a prompt; direct sending to a Codex chat is not included.

Feedback survives diff refreshes, repository switches, and review-progress resets. When a referenced section changes or disappears, its comment is flagged for rechecking and retains its original reference. Explicitly reassign it to the current section or turn it into a file comment. Feedback on files no longer in the diff remains editable and exportable in the builder, with a warning in the exported prompt.

**Publish to MCP** makes a fixed copy available to a connected agent. If another window changes the approved text, revisions or review, choose **Refresh preview**, check the updated wording and publish again. After restarting, open **Build prompt → Published batch** and choose **Copy instruction**. Use **Review storage → Published feedback → Revoke access** to remove a handoff. Revocation cannot recall copies already read by an agent.

After an agent reports a comment as **Addressed**, inspect the change and resolve or reopen the comment yourself. Editing a comment leaves published copies unchanged. You can finish reviewing every section and still have open feedback.

## Preview files

Changed binary files show **Original** and **Working tree** side by side. Each pane has its own controls, retry state, and download. Panes stack on narrow screens; added or deleted files show their available revision.

![Original and working image revisions displayed together with separate scale controls and downloads.](docs/images/binary-comparison.jpg)

| Format                | Preview                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| Images, including SVG | Browser-supported rendering, dimensions, and zoom                                                   |
| PDF                   | Page navigation, zoom, and selectable text where the document contains it                           |
| DOCX                  | Paragraphs, tables, and embedded images                                                             |
| DOC                   | Extracted text                                                                                      |
| XLSX                  | Worksheet selection and cell values                                                                 |
| CSV                   | A table alongside the unified diff                                                                  |
| Markdown              | **Diff / Preview** with tables, checklists, highlighted code blocks, and repository-relative images |
| Audio and video       | Native browser playback for supported formats and codecs                                            |

Previews run locally and support files up to **25 MiB per revision**. XLSX displays up to 20 worksheets, 200 rows, and 50 columns per sheet; CSV displays up to 200 rows and 50 columns. Markdown previews show up to 500,000 characters, and DOC text up to 200,000 characters. Unsupported, damaged, or password-protected files show a fallback. Remote Markdown images remain placeholders, and documents are not sent to an external viewer.

If a file changes after capture, a stale preview may become unavailable. [Review the update](#complete-review-cycles) to see the new revision.

## Text diff utility

Open **Text diff utility** from the welcome screen or toolbar utility actions (inside **More actions** on compact screens). It opens in a separate tab or desktop window. During browser development, you can also open [the utility directly](http://127.0.0.1:5173/tools/text-diff) without selecting a repository.

Paste or type into **Original** and **Modified** to see live, side-by-side differences, with changed lines and text highlighted. Both panes are editable and support undo/redo. Use **Swap**, **Clear both**, **Wrap lines**, and the previous/next change buttons to inspect the comparison. Wrapping starts enabled, and the panes stay side by side on narrow screens.

Comparison is case-sensitive and includes whitespace changes. Line endings normalize to LF. Text stays in memory in the utility's browser tab, is never sent to the local server or an external service, and clears on reload. The utility works independently of Git review, feedback, and agent connections, and uses your saved appearance preference.

## Connect an agent

Use **Connect agent** to copy one MCP configuration for all your checkouts. Pass the checkout path when capturing and the returned capture reference when submitting. Agents can deliver plans to a different checkout, including while Ordiff is closed. The local stdio MCP server captures independent agent snapshots, proposes behavior plans, reads explicitly published feedback batches, and records outcome reports. Agents cannot resolve comments or mark code reviewed.

See [MCP setup and tool behavior](docs/mcp.md) for configuration, limits, and the plan lifecycle.

## Local state

The checkout registry and last selection live in `.ordiff/workspace.json` during development and `~/Library/Application Support/Ordiff/workspace.json` on macOS. The adjacent `reviews/` directory stores comparisons, passes, and published feedback. The `handoffs/` directory holds queued deliveries. Navigation, drafts, and appearance use the browser or desktop WebView’s local storage. **Close repository** returns to the chooser. You can reopen a checkout from its saved review.

Saved comments and passes for real repositories survive restarts. Removing a recent entry hides the checkout and keeps its review data. See [storage and recovery](docs/development.md#review-storage-and-recovery) for backups and draft conflicts.

If Ordiff reaches its storage limit, the saved review stays open. Choose **Manage storage → Clear historical source** to remove eligible historical source while retaining decisions and feedback. Choose **Retry scan**, then **Review update** when ready. If the capture still cannot fit, clear historical source in another checkout or narrow the diff. **Delete repository review data** also erases feedback and history.

When importing older drafts, Ordiff keeps overlength text. Copy it before shortening it to the 50,000-character editing limit. If an import skips a draft, use **Show original drafts** in **Feedback** or **Build prompt** before clearing local data.

## Development and checks

```sh
npm test
npm run build
npm run preview
```

`npm test` runs core and UI tests. The production build includes strict TypeScript checking. Development and production preview both use port 5173, so run one at a time.

See [the development guide](docs/development.md) for source layout, rendering packages, local interfaces, and verification.
