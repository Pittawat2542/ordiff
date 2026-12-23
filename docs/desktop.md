# Ordiff on macOS

Ordiff requires Apple Silicon, macOS 14 or later and Git on the system path. The [0.5.0 ZIP](https://github.com/Pittawat2542/ordiff/releases/tag/v0.5.0) and local builds use ad-hoc signatures without Apple notarization. Gatekeeper may block the download. Updates are manual. **[Back up existing reviews](#upgrade-from-040-and-roll-back) before replacing or opening a new version.**

## Build and install

Install Apple’s Command Line Tools (`xcode-select --install`), rustup and Node.js 22.13 or later. The checkout pins Rust 1.95. Run from the repository root.

```sh
npm ci
npm run desktop:build
npm run desktop:verify
```

The build bundles a checksum-verified Node 24.22.2 runtime in `src-tauri/target/release/bundle/macos/Ordiff.app`. Verification stages a temporary upgrade, checks signatures and exercises the bundled backend and MCP adapter on a temporary port. It leaves your reviews untouched.

For a first install, run `npm run desktop:install` or place the extracted app in `~/Applications`. Open **Ordiff** from Finder or Spotlight. The installed app needs Git but runs independently of this checkout and your Node installation.

Keep `strip = "none"` in [Cargo.toml](../src-tauri/Cargo.toml) for the [Rust compiler plugin issue on macOS 27](https://github.com/rust-lang/rust/issues/157750). See the [release guide](releases.md) for distribution signing and notarization.

## Upgrade from 0.4.0 and roll back

1. Save or copy pending comments, conflicting drafts and general instructions. Quit Ordiff and stop MCP adapters and servers using its data.
2. Keep your macOS account and back up its WebKit profile for unsent drafts, appearance and navigation. Browser development uses a separate browser profile and `.ordiff/` directory.
3. Copy the entire desktop data directory, including captured source and queued handoffs, to a private location. Run these commands together. **Stop if the copy fails or `diff` reports differences.**

```sh
data="$HOME/Library/Application Support/Ordiff"
backup="$(mktemp -d "$HOME/Ordiff-backup.XXXXXXXX")" &&
  ditto "$data" "$backup/Ordiff" &&
  diff -qr "$data" "$backup/Ordiff" &&
  printf 'Backup folder  %s\n' "$backup"
```

4. After verifying the build, run `npm run desktop:install`. Save the printed path to the previous app. If replacing a downloaded app manually, save the previous bundle first.
5. Reopen the same checkout. Check the pass, deferred notes, comments, published instructions, queued plans, position and drafts. Quit and relaunch before removing any backup. Recopy **Connect agent** if the app moved or the configuration lacks the data root.

### Recover an interrupted install

The installer attempts rollback if replacement or verification fails. Press **⌘⇧.** in Finder to inspect `~/Applications/.Ordiff-upgrade-*/`. The previous bundle is `Ordiff.app`. The staged copy is `Incoming.app`.

### Roll back to the previous version

Stop all writers again. Move the newer app and data aside for later recovery. Restore the previous bundle to `~/Applications/Ordiff.app` and its matching data directory to the original path. Never merge the directories. Restore the matching WebKit profile if needed. Verify the signature before reopening.

```sh
codesign --verify --deep --strict "$HOME/Applications/Ordiff.app"
```

For a lock error, quit other instances. For an unsupported schema, use the matching version or backup. Leave locks and metadata intact.

## Lifecycle and storage

Tauri displays the UI in WKWebView at `http://127.0.0.1:47831`. Only the main window at this origin can open the single-folder picker. External links open in their default apps. Downloads get unique names in Downloads.

A second launch focuses the existing window. Closing the last window or choosing **Quit** stops the backend and its workers within five seconds. Minimizing leaves the backend available for [MCP feedback](mcp.md). Agents can queue plans while Ordiff is closed. Retry failed imports from the repository switcher.

If storage fills, choose **Manage storage → Clear historical source → Retry scan**, then **Review update** when ready. See [storage and recovery](development.md#review-storage-and-recovery).

## Startup and idle behavior

The shell waits 20 seconds for backend readiness. Measure startup through the first complete workspace response with `npm run desktop:benchmark`. See [performance budgets](development.md#performance-budgets).

Git scans run while clients subscribe to `/api/events`. Hidden, minimized, unfocused and sample views disconnect. Returning to a review reloads saved state. Hidden media stays paused.

## Manual validation

Use a disposable account and checkout. **`npm run desktop:dev` uses the installed app’s data directory.** Record the commit, OS, chip, power mode, fixtures, expected results and observations.

| Area | Checks on the packaged app |
| --- | --- |
| Installation | Fresh install, upgrade, failed replacement, restore, Finder launch, second launch and relaunch from minimized |
| Reviews | Picker cancellation, invalid folders, spaces, worktrees, search, recent removal, unchanged refresh, update notice and activation, defer, Undo and history. Verify position, theme, feedback and drafts after restart. |
| Feedback and MCP | Offline delivery, proposal acceptance, publication, stale preview, report, human resolution, clipboard and Markdown download. Confirm revocation persists after relaunch. |
| Documents | Markdown, PDF, DOCX, XLSX and both image panes. Test independent zoom, retry and downloads. Keep the text utility open after closing the main window. |
| Accessibility | Keyboard and VoiceOver in both themes. Check focus order and return, Escape, search, gutter selection, line and newline announcements, dialogs, errors and live notices. Test Reduce Motion, Increase Contrast, 200% zoom and minimum window size. Check 390 px in a browser. |
| Lifecycle | Occupied port, backend failure, parent termination and sleep/wake during a pending edit. Verify reconnection, drafts, process exit and port release after Quit or last window close. |

On battery, let startup settle. In Activity Monitor, sum CPU time changes for Ordiff, Node and WebKit’s WebContent, Networking and GPU helpers. Measure 300 seconds foreground and 300 minimized. Target **under three CPU seconds per interval** across the group. Confirm scans stop without subscribers. Record RSS and Energy Impact, then repeat with a document open.
