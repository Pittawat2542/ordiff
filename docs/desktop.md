# Ordiff on macOS

Ordiff targets Apple Silicon and macOS 14 or later. A Tauri 2 shell displays the production React app in WKWebView. The bundled Node 24.22.2 ARM64 runtime serves the UI and Git/MCP API at `http://127.0.0.1:47831`. Preparation verifies the archive's pinned SHA-256 and includes the runtime dependencies, shared contracts and Node license. The local build is ad-hoc signed. Updates are manual.

## Build and install

Install Git, Apple's Command Line Tools, rustup and Node.js 22.13 or later. The repository pins Rust 1.95. Build and verify from the checkout.

```sh
npm ci
npm run desktop:build
npm run desktop:verify
```

The output is `src-tauri/target/release/bundle/macos/Ordiff.app`. Verification stages a copy in a temporary directory, checks strict code signatures and runs the packaged backend and stdio adapter on an ephemeral port. It does not launch the native window, register an app or open your reviews.

On a first install, run `npm run desktop:install`. Existing users should follow the backup steps below before installing. Open `~/Applications/Ordiff.app` from Finder or Spotlight. Choose **Options → Keep in Dock** to pin it. Git must remain installed on the standard system path. The installed app runs independently of Homebrew, Terminal and this checkout.

## Upgrade from 0.4.0 and roll back

1. Save or copy pending comments and general instructions. Check for unsaved drafts and conflicts. Quit Ordiff, stop its MCP adapters and close any development server using the same data. Avoid opening the new build before the backup.
2. Back up the entire data directory to a private location with adequate free space. The example below uses a new directory under your home folder. It includes the checkout registry, source blobs, snapshots, review records and the entire offline handoff inbox. Verify the copy before continuing.

```sh
data="$HOME/Library/Application Support/Ordiff"
backup="$(mktemp -d "$HOME/Ordiff-backup.XXXXXXXX")"
ditto "$data" "$backup/Ordiff" && diff -qr "$data" "$backup/Ordiff"
printf 'Backup folder  %s\n' "$backup"
```

3. Retain the original macOS account and WebKit profile. A system backup such as Time Machine can preserve that profile. The data directory alone cannot restore unsent WebView drafts, appearance or navigation. Browser users should back up the checkout's `.ordiff/` and their original browser profile separately. Protect these backups like source code.
4. Run `npm run desktop:install` after verifying the new bundle. The installer checks for running app and adapter processes, stages and verifies a private copy in `~/Applications`, then moves the previous bundle into a unique hidden `.Ordiff-upgrade-*/Ordiff.app` directory. Save the printed path. A failed swap or final signature check triggers rollback. An interruption can leave the old app in that directory. Use **⌘⇧.** in Finder to show hidden items.
5. Reopen the same checkout. Verify the displayed pass, deferred note, comments, published instruction, queued plans, navigation and drafts before making new decisions. Leave the backup in place through a quit and relaunch. Recopy **Connect agent** if the app moved or the configuration lacks the data root.
6. To roll back, quit all writers again. Move the failed app and its current data directory aside under unique names. Move the saved previous bundle back to `~/Applications/Ordiff.app`. Restore the matching pre-upgrade `Ordiff` data directory to its original location, without merging trees. Restore the matching profile from backup if needed. Verify the signature and open the old app. Keep the newer data separately for recovering work made since the upgrade. Delete old backups only after checking recovery.

If an install was interrupted, inspect the hidden upgrade directory for the original `Ordiff.app`. The staged copy is named `Incoming.app`. If the backend reports a lock, quit any other instance and reopen. If a schema is unsupported, use the matching version or restore a known-good backup. Avoid deleting lock files, editing metadata or resetting review data to fix an upgrade.

## Lifecycle and storage

The native app waits up to 20 seconds for an explicit backend readiness message. An occupied port or startup failure opens an error window. Unexpected backend exit opens an actionable dialog. A second launch focuses the existing window. External links open in their default app, the text utility opens its own window and downloads use unique names in Downloads.

Closing the last window or choosing Quit closes the backend's parent pipe. Node terminates active Git subprocesses, HTTP/SSE connections and document workers. The native shell enforces a five-second shutdown deadline. A native crash also closes the pipe. MCP adapters belong to their clients and can queue plans with the app closed. Feedback tools need a running backend.

The desktop data root is `~/Library/Application Support/Ordiff/`. The app imports queued deliveries on launch. Failed imports stay available for retry from the switcher. The saved snapshot remains open when working files change. Choose **Review update** to advance. If a capture hits the storage limit, use **Manage storage → Clear historical source → Retry scan**. Review records, feedback and the open pass remain available. See [storage and recovery](development.md#review-storage-and-recovery).

The main window alone may call `pick_repository_directory` at the loopback origin. Capability and runtime checks restrict the command to one native single-folder dialog. No general filesystem or shell permission is exposed. Development uses a separate origin and data root. For UI development, `npm run desktop:dev` builds resources and opens the debug shell. Use a disposable account for tests because the native shell uses the desktop data root.

## Startup and idle behavior

The backend defers document and plan parsers until needed. Readiness of the listening socket can precede restoration. Measure through the first complete workspace response. See [performance budgets](development.md#performance-budgets) and `npm run desktop:benchmark`.

The visible review subscribes to `/api/events`. Git change detection runs while a client is subscribed, including periodic verification. SSE has no heartbeat. Hidden, minimized, unfocused desktop and sample views disconnect. Returning to the review synchronizes durable state. Reconnect failures use bounded backoff. Hidden media pauses and stays paused on return. CSS supports reduced motion.

## Manual validation

Use a disposable macOS account and checkout, never a personal review directory. Record the commit, OS, chip, power mode, test data, expected result and observed result for each row. Repeat after changes to the package, UI, persistence or detector.

| Area | Check on the packaged app |
| --- | --- |
| Installation | Test a fresh install, the 0.4.0 upgrade above, a failed replacement and a restore from backup. Check Finder launch, a second launch and relaunch from a minimized window. |
| Picker and reviews | Try Cancel, an invalid folder, a path with spaces and a worktree. Check search, recent removal, unchanged refresh, background change notice, update activation, defer, Undo and pass history. Verify position, theme, feedback and drafts after quitting. |
| Feedback and MCP | Use a local test client. Exercise offline delivery, a proposal and acceptance, publication, a stale preview conflict, report, human resolution and revocation. Verify revoked instructions disappear after relaunch. Check clipboard and actual Markdown download. |
| Documents and utility | Check Markdown, PDF, DOCX, XLSX and both image panes. Exercise independent zoom, retry and download. Open the text utility, compare edits, close the main window and confirm the utility still works. |
| Accessibility | Use keyboard only and VoiceOver in both themes. Check focus order and return, Escape, search, gutter selection, announced old/new lines and missing newlines, dialog names, save errors and live notices. Enable Reduce Motion and Increase Contrast. At 200% zoom and the minimum window size, keep review controls reachable. Use a browser for the 390 px layout. |
| Lifecycle | With an isolated port fixture, check occupied-port recovery, backend failure and native-parent termination. Confirm the final window and Quit release port 47831 and app-owned processes exit. Sleep and wake the laptop during a review and a pending edit. Check reconnection and draft integrity. |
| Energy | On battery, let startup settle. In Activity Monitor total the CPU-time deltas of the native app, bundled Node and its WebKit WebContent, Networking and GPU helpers for 300 seconds foreground and another 300 minimized. Record RSS and Energy Impact. Repeat with a document open. |

The idle target is **below 1% of one core** in each interval, or less than three CPU seconds across the group per 300 seconds. Check that hidden reviews stop scanning when there are no other subscribers. Energy Impact is relative. Neither summed RSS nor a short CPU sample establishes battery life. Earlier 0.2.0 readings predate the visible-only detector and cannot qualify this release.

Rust 1.95 has a macOS 27 loader issue with stripped compiler-plugin debug information. The manifest sets `strip = "none"` for release and build dependencies. See [the upstream issue](https://github.com/rust-lang/rust/issues/157750). Distribution signing, notarization and release approval are covered in the [release guide](releases.md).
