# Ordiff

Review related Git changes across code, tests and docs. Group sections by behavior yourself or ask an agent to propose a reading order. You decide what counts as reviewed.

![A review path connects a pipeline change to its UI, tests and docs.](docs/images/review-workspace.png)

## Run locally

### macOS desktop app

[Download Ordiff 0.5.0](https://github.com/Pittawat2542/ordiff/releases/tag/v0.5.0) for Apple Silicon, macOS 14 or later and Git. The ZIP has an ad-hoc signature and no Apple notarization. If Gatekeeper blocks it, [build and install from source](docs/desktop.md#build-and-install).

Updates are manual. Before replacing an installed app, read the [release notes](CHANGELOG.md) and [back up your reviews and drafts](docs/desktop.md#upgrade-from-040-and-roll-back).

### Browser development

With Git and Node.js 22.13 or later, run these commands from the checkout and open [Ordiff in your browser](http://127.0.0.1:5173).

```sh
npm ci
npm run dev
```

### Try a review without a repository

Choose **Try the sample review**. Mark one section reviewed, defer another, then add a comment and choose **Build prompt**. **Explore a review cycle** shows a second pass, addressed feedback and a proposed plan. Sample data stays in your browser or desktop WebView.

## Open and switch repositories

Choose **Browse folders** or enter a local path such as `~/projects/my-app`. Selecting a subfolder opens its Git root. Each worktree has its own review.

Click the repository name or press **⌘/Ctrl+Shift+K**. Search by name, branch or path, then use the arrow keys and Enter. Opening a checkout resumes your review. Choose **Open update** to see a newer snapshot.

Use **Manage repositories…** to add a checkout or remove a recent entry without deleting reviews. **Close repository** returns to the chooser.

## Choose a comparison

Open the menu beside **Pass**, choose a comparison and select **Open comparison**. Ordiff reads local Git history without editing files, staging changes or fetching branches.

| Comparison | What you see |
| --- | --- |
| **Working changes** | Staged, unstaged and non-ignored untracked changes against `HEAD`. Works before the first commit. |
| **Branch changes since merge-base** | Changes from the common ancestor of the base and head branches to the head tip. |
| **Between commits** | Changes from the before commit to the after commit. Use commit IDs to fix both endpoints. |

The last two modes exclude uncommitted edits. Fetch missing branches in your Git client. If Git finds zero or multiple merge bases, choose **Between commits**.

## Review changes

1. Start in **All changes** or choose **Organize behaviors**. Each section covers one change, even when several share a file. **Ungrouped changes** lists sections outside the plan.
2. Follow the steps above the diff and open **Explanation** for context. Search filenames and code across the diff, then filter by file, status, feedback or changes since the last pass.
3. Choose **Mark reviewed & next** to advance. On reviewed sections, **Continue** keeps your decision. **Mark unreviewed** reverses it.
4. Choose **Defer & next** to leave a section unreviewed in **Needs another look**. Add an optional reason with the note button. Ordiff clears filters if they hide the next section.

**Undo** restores your last decision, location, reason and filters for six seconds. Another decision or a change of checkout or snapshot ends that window.

| Shortcut | Action |
| --- | --- |
| **J** / **K** | Next / previous section |
| **R** | Mark reviewed or continue |
| **D** | Defer and continue |
| **⌘/Ctrl+K** | Search changes |
| **⌘/Ctrl+B** | Toggle the desktop sidebar |
| **?** | Show all shortcuts |

### Inspect and comment on lines

Use **Diff display** for unified or split views, wrapping, word highlighting and whitespace hiding. Expand context by 20 lines or open the full file on either side. File modes and missing final newlines count as changes. Symlinks display their target text without opening the destination.

Click a line number and Shift-click another on the same side. Quotes can span up to 100 lines and must fit within 16 KiB. With the gutter focused, use **↑/↓** to move, **←/→** to switch sides and **Shift+↑/↓** to extend. **Skip to review controls** bypasses the code.

## Complete review cycles

![A second pass shows deferred work and addressed feedback awaiting verification.](docs/images/review-cycle.png)

A snapshot captures the diff. A pass records your decisions on that snapshot. When Ordiff detects edits, choose **Changes available → Review update** to start a new pass. Refreshing unchanged content keeps your progress.

Open **Pass → History** to revisit a pass. **Since previous pass** shows added, modified, unchanged and removed sections. Reconfirm previously reviewed sections in each new pass.

## Turn feedback into prompts

In **Feedback**, add file, section or line comments and label them **Change**, **Keep** or **Note**. Use **General instructions** for the whole task. Edits autosave independently of review progress.

1. Open **Build prompt** and choose files and instructions. The preview includes open and addressed comments by default. Choose **Include resolved feedback** to add the rest.
2. Check flagged references after a refresh. Reassign a stale comment to the current section or make it a file comment. Comments on missing files remain editable and exportable.
3. Choose **Copy prompt** or **Download Markdown**. If clipboard access fails, use **Select prompt text**. You can prepare another batch without closing the builder.

## Connect an agent

Use **Connect agent** to copy one [Model Context Protocol (MCP) configuration](docs/mcp.md#setup) for all checkouts. Agents can propose reading paths even while Ordiff is closed.

**Publish to MCP** shares a fixed copy of selected feedback. [Copy the instruction, review outcomes or revoke access](docs/mcp.md#human-handoff). Only you can resolve comments or mark code reviewed.

## Preview files

![Original and working images with independent zoom controls and downloads.](docs/images/binary-comparison.jpg)

Each revision has independent controls, retries and downloads. Previews run locally and accept up to **25 MiB per revision**. If a file changes after capture, choose **Review update** to preview the new version.

| Format | Preview |
| --- | --- |
| Images and SVG | Dimensions and zoom |
| PDF | Pages, zoom and selectable text where available |
| DOCX | Formatted text, tables and embedded images |
| DOC | First 200,000 characters of extracted text |
| XLSX / CSV | First 200 rows and 50 columns, up to 20 worksheets for XLSX |
| Markdown | First 500,000 characters, including tables, checklists, code and repository images. Remote images stay placeholders. |
| Audio and video | Playback for supported browser codecs |

## Text diff utility

Open **Text diff utility** from the welcome screen, toolbar or **More actions**. In development, [open the utility directly](http://127.0.0.1:5173/tools/text-diff). Edit either pane, swap sides or jump between changes.

Comparison preserves case and whitespace and normalizes line endings to LF. Text stays in the window, never reaches the server and clears on reload.

## Local state

Ordiff stores reviews in `.ordiff/` during browser development and `~/Library/Application Support/Ordiff/` on macOS. Keep the original browser or WebView profile for pending drafts, appearance and navigation.

At the storage limit, choose **Manage storage → Clear historical source → Retry scan**. This preserves decisions and feedback. **Delete repository review data** also erases feedback and history. See [storage, draft conflicts and recovery](docs/development.md#review-storage-and-recovery).

## Development and checks

Run `npm test` and `npm run build` before submitting changes. See the [development guide](docs/development.md), [performance budgets](docs/development.md#performance-budgets) and [release checklist](docs/releases.md#candidate-checklist).
