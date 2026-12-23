# Changelog

## 0.5.1 — 2026-12-23

- Open large changes faster with batched Git reads. In a [local benchmark](docs/development.md#performance-budgets), capturing 500 files took 328 ms, down from 4.65 seconds. Packaged JavaScript shrank by 52%.
- Reuse unchanged diff rows and search indexes when navigating, editing feedback and saving decisions. Load pages of source without copying the full snapshot.
- Keep search hits visible when switching sections or refining a query. Avoid scroll jumps between split panes with different line lengths.
- Show both sides of file and symlink swaps and handle directories replaced by files.
- Keep the saved review plan intact when a write fails. Preserve access to updated behaviors after Undo.
- Update [PapaParse](https://github.com/advisories/GHSA-2m3w-6mh6-8j3w) for CSV previews and [parse5](https://github.com/advisories/GHSA-wp8c-jm64-5g84) for UI tests to address denial-of-service advisories.

Before upgrading, [back up reviews and drafts](docs/desktop.md#upgrade-from-040-and-roll-back). Restart MCP adapters and reload browser tabs after updating. The storage format and MCP inputs are unchanged from 0.5.0.

## 0.5.0 — 2026-12-12

### Changes

- Follow a behavior across code, tests and docs with a visible review path, an expandable explanation and an orange selection indicator in both appearances.
- Toggle the desktop sidebar beside the repository name or press **⌘/Ctrl+B**. Ordiff remembers the layout. Use **⌘/Ctrl+K** to reopen search and **Manage repositories…** in the switcher to access repository settings.
- Review executable-bit and file-type changes alongside edits. Symlink changes show target text without opening the destination. Missing final newlines identify the affected side and count as changes between passes.
- Restore the committed pass and its exact diff after an interrupted update. If the next capture exceeds the storage budget, keep reviewing the saved snapshot, clear historical source and retry.
- Bind MCP publication to the displayed selection, revisions, instructions, pass and snapshot. Review a refreshed preview after conflicts. Recover published instructions after restarting and remove handoffs when access is revoked.
- Preserve long legacy comments and surface skipped drafts for recovery. Verify the desktop replacement before switching apps, restore the previous bundle after a failed install and retain a copy for rollback.
- Keep decisions, comments and Undo aligned with the visible section. Preserve defer reasons and prevent shortcuts from changing a review behind a dialog.
- Restore automatic Git updates, distinguish binary revisions, and keep moved lines visible when hiding whitespace. Historical cleanup protects pending work.
- Isolate feedback saves by comparison, preserve drafts across retries and ignore stale updates after a reset or checkout switch.
- Reuse immutable snapshots for review saves and avoid duplicate downloads on the writing client. Existing clients can still request full workspace responses.
- Load the text utility separately, defer syntax highlighting until opening a diff and bound rendering for dense search results.
- Navigate line numbers with the arrow keys. Keep defer notes, prompt export and review controls accessible on small screens and alongside the feedback rail.

### Upgrading from 0.4.0

Quit Ordiff and its MCP clients. [Back up the data root and preserve your browser or WebKit profile](docs/desktop.md#upgrade-from-040-and-roll-back). Keep the old app with that backup for rollback. Existing workspace and review schemas remain readable. Older captures may require a new scan to recover information omitted by 0.4.0. Review the new snapshot before advancing.

The five [MCP tools](docs/mcp.md) keep their inputs. Restart adapters and reload open browser tabs after updating. Older UI requests containing only IDs and an inclusion flag can no longer publish. Previously published batches retain their original text.

### Verification and limitations

See the [0.5.0 validation record](docs/releases.md#050-package-verification) for test results, build warnings and outstanding [manual desktop checks](docs/desktop.md#manual-validation). The Mac download has an ad-hoc signature and no Apple notarization. Gatekeeper may block it.

## 0.4.0 — 2026-11-21

- Switch between repositories and worktrees from the toolbar dropdown or with ⌘/Ctrl+Shift+K. Each checkout resumes its review position and drafts. Press **?** for the in-app shortcut sheet.
- Agents can deliver review plans to background checkouts. Handoffs queue locally while Ordiff is closed and import on launch. The switcher shows incoming activity and import failures.
- The checkout registry is seeded from existing repository history. See [MCP integration](docs/mcp.md) for checkout-scoped handoffs and receipts.
- Review header controls fit narrow windows, and diff controls and code spacing are more consistent.

## 0.3.1 — 2026-11-21

- Long code lines wrap within unified diffs, split diffs, and the full-file view. The gutter shows each source line number once, beside its first visual line.

## 0.3.0 — 2026-11-13

First tagged release of Ordiff, a local Git review workspace for macOS and browser development.

### Included

- Review working changes, branch comparisons, and two commits with persistent review passes and captured source.
- Follow behaviors across files, organize groups manually, and preview agent-proposed plans before accepting them.
- Capture file, section, and line feedback; publish immutable MCP batches; inspect agent outcomes; resolve feedback yourself.
- Compare passes, defer sections, search and filter changes, and export selected feedback as Markdown prompts.
- Preview images, Markdown, PDF, Word documents, spreadsheets, CSV, audio, and video locally; compare pasted text in a separate utility.
- Run a self-contained Apple Silicon desktop app with a bundled Node runtime, native repository picker, and recent repository history.

### Compatibility and upgrades

- Desktop requires Apple Silicon, macOS 14 or later, and Git. Browser development requires Node.js 22.13 or later and Git.
- This release aligns the package, desktop, and MCP versions at 0.3.0. The earlier MCP plan transport changed; reconnect using **Connect agent** and consult `docs/mcp.md` rather than reusing older tool payloads.
- Quit Ordiff before replacing the app. Updates are manual and preserve local state. Back up `~/Library/Application Support/Ordiff` before upgrading; retain browser/WebView data if you need local drafts and appearance settings.

### Release scope

This is a 0.x release for local use. The macOS app is ad-hoc signed, not Developer ID signed or notarized; macOS may block an app downloaded from GitHub. Building locally is the supported fallback. There is no automatic updater.

VoiceOver, physical sleep/wake, and renewed energy measurements for the review-cycle implementation remain manual checks. Older desktop measurements do not establish the current version's energy use. Intel macOS, Windows, and Linux desktop packages are not included.

### Verification

- 75 core tests and 96 UI tests passed.
- Strict TypeScript checking and the production build passed; Vite reported large-chunk warnings.
- The native release build and packaged integration test passed, including strict signature verification, bundled Node, Git, MCP, and backend shutdown.
- The runtime npm dependency audit reported zero known vulnerabilities at release time. Packaging still reports deprecated transitive dependencies.
