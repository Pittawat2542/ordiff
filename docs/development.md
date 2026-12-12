# Developing Ordiff

Ordiff uses React, TypeScript, Vite, Tailwind CSS, and locally owned shadcn/ui controls. The Git API and MCP server are Node.js modules.

## Run the workspace

Install Node.js 22.13 or later and Git. From the checkout root, run the following commands.

```sh
npm ci
npm run dev
```

Open [the workspace](http://127.0.0.1:5173) and [try a sample review](../README.md#try-a-review-without-a-repository). Vite serves the UI and API together. Stop it with Ctrl+C before switching to `npm run build` followed by `npm run preview`. Both servers require port 5173 and share the checkout’s `.ordiff/` directory. If the backend reports `DATA_LOCKED`, close the other process using that directory before retrying.

### Test with isolated data

Use the production bundle and a temporary data directory to test imports, cleanup or recovery. In a POSIX shell, run the following commands.

```sh
npm run build &&
  data_dir="$(mktemp -d)" &&
  printf 'Test data in %s\n' "$data_dir" &&
  ORDIFF_DATA_DIR="$data_dir" ORDIFF_PORT=0 node server/desktop.js
```

Keep stdin open. Open the `url` from the server’s JSON output in a fresh browser profile and use a disposable Git checkout. Port `0` lets the OS pick a free port. Stop with Ctrl+C. The printed directory retains test snapshots and feedback until removed.

Keep `ORDIFF_DATA_DIR` set for this command. Without it, `server/desktop.js` uses the desktop app’s data directory. Vite always uses `.ordiff/` in this checkout.

### Dependency updates

CI and desktop preparation use `package-lock.json`. Keep the pnpm lockfile and overrides in sync for contributors using pnpm. ExcelJS uses the browser build in its worker. Its Node dependencies have scoped overrides for glob, unzipper and uuid. Recheck real XLSX parsing and both lockfiles when updating them.

## Source layout

| Location                                   | Responsibility                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `src/routes.ts`                            | Loads the standalone text utility or the review workspace on demand                                     |
| `src/App.tsx`                              | Workspace composition, dialogs, keyboard shortcuts, and drawer focus                                    |
| `src/hooks/use-review.ts`                  | Workspace requests, revision subscriptions, browser persistence, explicit review decisions, advancement, and Undo |
| `src/review.ts`                            | Dataset-independent review state, navigation, search, filtering, and progress                           |
| `src/feedback.ts`, `src/prompt.ts`          | Feedback state, captured references, legacy-note import, and deterministic selected-prompt generation  |
| `src/hooks/use-feedback.ts`                | Comparison-scoped autosave, draft recovery, reset handling, and sample feedback                          |
| `src/sample-data.ts`                       | The built-in example review; separate from repository parsing and the review model                      |
| `src/types.ts`                             | Frontend data contracts                                                                                 |
| `src/diff-view.tsx`                        | Unified diff, preview tabs, and original/working comparison panes                                       |
| `src/lib/diff-lines.ts`, `src/hooks/use-line-gutter.ts` | Source coordinates, search windows, comment counts, and keyboard selection                |
| `src/lib/diff.ts`, `src/lib/highlight.ts`  | Change counts and language-aware highlighting                                                           |
| `src/components/`                          | Navigation, review content, footer, dialogs, and file viewers                                           |
| `src/components/ui/`                       | Shared button, input, and textarea controls                                                             |
| `src/style.css`, `src/preview.css`, `src/feedback.css` | App themes, layout, accessibility, previews, feedback panels, and prompt builder                              |
| `server/git.js`                            | Read-only Git snapshots and independently identified hunks                                              |
| `server/files.js`, `server/word-worker.js` | Snapshot-authorized file access, Markdown images, and DOC text extraction                               |
| `server/workspace.js`                      | Serialized repository and plan operations, validation, and disk persistence                             |
| `server/api.js`                            | Loopback HTTP interface shared by development and production preview                                    |
| `server/mcp.js`, `server/schema.js`        | Stdio tools and review-plan schema                                                                      |
| `server/review-store.js`, `server/cycle-api.js` | Durable review operations and snapshot-scoped HTTP routes |
| `shared/prompt.js`, `shared/contracts.js` | Preview rendering, approval digest and validation |
| `server/handoff-queue.js`, `server/data-lock.js` | Offline SQLite deliveries and backend ownership |

## Rendering

Source diffs use Lowlight grammars, with original and working streams highlighted independently so multiline syntax does not leak between revisions. Markdown uses react-markdown and remark-gfm; raw HTML is omitted, relative images are authorized through the local API, and external images do not load automatically.

PDFs use react-pdf and PDF.js. Vite bundles the matching worker and serves cMaps, standard fonts, and WebAssembly assets locally. Keep these assets aligned with the installed PDF.js version. The viewer disables document-level Suspense so its binary input stays mounted during loading; callbacks handle errors and password-protected files.

DOCX conversion uses Mammoth, with embedded style maps and external-file access disabled. The resulting HTML passes through the browser Sanitizer API where available, with DOMPurify as a fallback. Only supported embedded raster images are retained. XLSX uses ExcelJS, CSV uses Papa Parse, and DOC text uses word-extractor. DOCX and XLSX parsing run in browser workers; DOC extraction runs in a bounded Node worker. Parsers and PDF rendering load on demand. Images and audio/video use native browser rendering.

Comparison panes load and retry independently. Preserve those boundaries when changing viewers so a failed revision does not replace the other pane's contents or controls.

## Local interfaces and persistence

The workspace API publishes typed SSE events with a monotonic revision per service session and resource identity. The detector checks Git metadata while clients are subscribed, normally every five seconds. It captures changes on a new signature and periodically verifies unchanged signatures. A scan failure emits one unnumbered `scan-failed` event per outage. Clients can still refresh manually. Candidate snapshots await activation. Clients reload durable state on reconnect.

Cycle writes carry a `clientMutationId`. The writing client uses the matching POST response for the next revision. Other subscribers and clients with missing events reload the workspace. A client that sends a matching `knownSnapshotId` receives `reviewUpdate` and reuses its immutable sections and files. Older clients and changed snapshots receive a complete `workspace`.

`server/review-store.js` owns snapshots, comparison-scoped passes, comments, batches, reports, and plan revisions. `server/cycle-api.js` exposes resource endpoints and the transitional `/api/cycle` adapter. `shared/contracts.js` supplies Zod validation and inferred frontend types. Snapshot capture and Git resolution stay in `server/git.js`; source serving stays in `server/files.js`. The standalone text utility sends no text to these endpoints.

The shared repository chooser is in `src/components/repository-chooser.tsx`. Full workspace responses and mutation responses include `recentRepositories: { name, path }[]`. The `recentRepositories` list holds up to ten canonical roots. Explicit opens update recency and restoration preserves the order. The separate `repositories` registry backs the switcher and tracks each checkout’s comparison and unread activity. Removing a recent entry hides it in the registry and preserves its review data. Legacy state seeds history from an accessible active repository. `POST /api/recent-repositories/remove` accepts `{ path }`, persists removal, and publishes a revision without changing the active review or plan. Client history updates use the same request-generation guard as workspace selection.

`GET /api/directories?path=…&showHidden=true` returns `{ path, parentPath, homePath, breadcrumbs, directories }`. Breadcrumbs and directories contain `{ name, path }`; paths are absolute, and `parentPath` is null at the filesystem root. The endpoint reads one directory level, sorts folders by name, includes directory symlinks, and omits hidden folders unless requested. An omitted path uses the home directory; `~` and `~/…` are supported. Directory requests use the same loopback and same-origin checks as repository requests, never invoke Git, and never change workspace state. The chooser cancels superseded requests and falls back home if its initial folder is inaccessible.

Desktop browsing invokes the Rust `pick_repository_directory` command through `@tauri-apps/api/core`. Its explicit capability grants only that command to the main window at `http://127.0.0.1:47831/`; the command also validates the window and origin, permits only one native picker at a time, and returns one path or null on cancellation. The text-diff window has no picker capability. The selected directory then uses the existing HTTP repository connection flow. No JavaScript filesystem or shell permissions are granted.

File requests identify an authorized `sectionId`, exact `version`, and `side` (`before` or `after`). DOC text uses `format=text`; Markdown images use `resource` and must be referenced by that document. Original bytes come from the snapshot's Git blobs; working bytes must match the snapshot's hashes. Requests reject stale versions, changed bytes, symlink targets, paths outside the repository, and cross-origin access. File responses use attachment, no-store, and sandbox headers.

## Snapshot and feedback contracts

- Snapshot files record Git modes. A section with a nonstandard mode carries `modes.before` and `modes.after` (null for an absent side). `100644` denotes a regular file, `100755` an executable and `120000` a symlink. Capture reads a symlink's own target text, including for a dangling link. Link changes never enable document previews of the referenced file. Mode and type participate in identity and pass matching even when a content hunk also changes.
- A source row with `noNewline: true` lacks its final newline on the side identified by its coordinates. A context row applies to both sides. Markers consume no source line numbers. Retained 0.4.0 text can supply missing markers in memory without invalidating stored anchors. A subsequent capture can produce new IDs for corrected diffs. Missing modes and omitted link targets require fresh Git data.
- Only the active snapshot of a comparison receives its current pass. A capture response for another version can carry `cycle.pass: null`. Use the pass ID and expected decision revision from the displayed workspace. Background scans, retries and agent reads do not activate a new pass.
- The UI calls `publicationInput` from `shared/prompt.js` on the displayed selection. Both `POST /api/feedback-batches` and the `batch.publish` cycle action require `commentIds`, `includeGeneral` and `previewDigest`. SHA-256 covers the repository, comparison, reset generation, pass, snapshot, selected records with revisions, included instructions with revision and rendered Markdown. The server reconstructs this selection inside the serialized write. A stale or absent digest returns 409. Fetch fresh feedback, show the preview and require another user action. Never retry approval against newer text automatically.
- A successful publication persists the immutable selection before exposing it to readers. Revocation removes future access and the handoff in the UI. The digest detects stale approval. It provides no authentication. Keep the service on loopback. External integrations should use the [MCP tools](mcp.md).

## Review storage and recovery

`workspace.json` (schema 2) records the checkout registry, last selection and unread activity. Each worktree has its own `reviews/<path hash>/metadata.json` (schema 1) and `snapshots/`. Source text in `reviews/blobs/` can be shared across checkouts. Offline adapters write to `handoffs/inbox.sqlite`. One backend owns the data root. Unsupported schema versions are rejected. Opening a pre-schema workspace creates a separate `workspace.json.v1.backup` when migrating its active checkout.

Capture and review writes use private copies of mutable records. The store writes source first, then atomically replaces review metadata. If activation stops before the workspace index is replaced, startup uses the committed active pass and its snapshot together and repairs the stale index. The 0.4.0 fixture in `tests/fixtures/v0.4.0-review.json` contains the index, review metadata, snapshot and source from tag `v0.4.0`. `tests/workspace-recovery.test.js` rebinds its temporary checkout, checks decisions, deferred note, comments and an immutable batch, writes and reopens it. No previous binary or network access is required.

Retention targets ten snapshots per repository, subject to pins, a 512 MiB shared source budget, 64 MiB full text per snapshot and 2 MiB text per revision. Captures get a renewable 30-minute lease. The budget estimates serialized snapshot bytes, so disk usage can differ. Review records, captured quotes and published batches survive source eviction.

Over-budget captures return 413 `STORAGE_LIMIT`. During restore, the saved review remains readable with a storage warning. With no saved snapshot, the chooser reports the issue and other checkouts remain available. Existing feedback saves and cleanup are allowed under a reduced budget. Use **Manage storage → Clear historical source → Retry scan**. If necessary, clear history in another checkout using the shared budget or narrow the changes. A successful retry announces an update for explicit activation. **Delete repository review data** is a separate destructive operation requiring the checkout name.

The store writes each immutable snapshot once, then updates review metadata on decisions. Clearing historical source protects the active and latest snapshots of each comparison, pending proposals, and unsubmitted captures within their lease. Cleanup runs after the metadata commit and preserves blobs shared with other checkouts. A later write retries interrupted cleanup.

Legacy browser feedback and review keys import using an installation ID and digest. Matching progress imports into the active pass. Mismatched progress remains legacy history. The normal edit limit is 50,000 characters per comment or general instruction. Older long drafts retain their text. Skipped, conflicting or unreadable drafts are surfaced through **Show original drafts**. Copy them before clearing the profile. A confirmed repository reset clears browser drafts, navigation and legacy feedback for that checkout. The server checks the reset ID on new client writes so delayed requests cannot restore deleted content.

Appearance and navigation stay local to each client. Comment edits debounce for 400 ms and flush on blur. A local `.draft` outbox retains exact expected revisions and pending text until server acknowledgement. On conflict, **Use latest** discards the pending edit; **Save as another comment** preserves it separately. Retrying never silently overwrites another window's newer record. Keep the original browser profile when recovering unsent drafts.

Back up the whole data root and the browser profile while Ordiff and its MCP clients are stopped. Restore the data root as a unit using the matching application version. See the [desktop recovery steps](desktop.md#upgrade-from-040-and-roll-back). Development and desktop roots remain separate.

Resource mutations carry explicit IDs and optimistic revisions. Error responses identify conflicts (409), evicted source (410), limits (413), or invalid comparison selections (422). Legacy `/api/file`, workspace, and plan adapters remain for compatibility; new integrations should use snapshot-bound resources and MCP proposals.

Text pages and lists are bounded. Diff display pages mount at most 500 canonical rows, full-file pages request 200 lines, and word highlighting runs in a worker with workload limits. Whitespace hiding changes presentation only. Selected ranges keep revision side and inclusive source coordinates, with limits of 100 lines and 16 KiB captured quote/context. Original anchors remain available after reassignment.

## Verification

| Command             | Coverage                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck` | Strict TypeScript, including unused locals and parameters                                                           |
| `npm run test:core` | Review state, real temporary Git repositories, local file/API behavior, persistence, and a real MCP stdio handshake |
| `npm run test:ui`   | React interactions, navigation, review progression, Undo, preview modes, comparison panes, and error recovery       |
| `npm test`          | Both test suites                                                                                                    |
| `npm run build`     | Type checking and production bundles, workers, fonts, and PDF assets                                                |
| `npm run preview`   | Production build with the same local API                                                                            |
| `npm run desktop:verify` | Current bundle contents, strict signatures, isolated installer, bundled Git/MCP, offline handoff and shutdown |
| `npm run desktop:benchmark` | Startup, capture and decision latency against the verified macOS bundle |

Integration tests bind loopback ports and launch Git and Node workers. Browser checks should cover both appearances, desktop and drawer layouts, keyboard focus, long paths, empty and completed reviews, stale plans, and failed previews. For comparison changes, inspect both revisions and ensure zoom, page navigation, worksheet selection, downloads, and retries remain scoped to their pane.

For a focused check of the review workflow, run the integration and review-cycle tests from the checkout root.

```sh
node_modules/.bin/tsx --test tests/integration.test.js tests/review-cycle.test.js
npm run test:ui -- tests/ui/app.test.tsx tests/ui/review-cycle.test.tsx
```

The [CI workflow](../.github/workflows/verify.yml) runs tests, the type-checked production build, audits and macOS packaging. Hardware-dependent benchmarks run separately.

## Performance budgets

On a quiet Apple Silicon Mac, rebuild, verify and run `npm run desktop:benchmark`. The benchmark starts a fresh bundled Node process per launch, uses temporary data and reads through the complete JSON response. These are warm filesystem-cache measurements. Native window creation, WebKit paint and laptop energy use require separate checks.

| Workload | Release target | Local result on 2026-12-12 |
| --- | --- | --- |
| Empty workspace, spawn to first workspace response, median of five | ≤300 ms | 52.6 ms |
| Restore a saved plan over 40 untracked TypeScript files, median of five | ≤1,000 ms | 485.9 ms |
| Open 500 untracked files including a 20,000-line diff, one capture | ≤10 s | 4.62 s |
| Save 20 distinct decisions on that snapshot using `knownSnapshotId`, p95 | ≤200 ms and no retransmitted diff | 1.7 ms |
| Native process group idle, 300 s foreground and 300 s minimized | <1% of one core in each interval | Manual check pending |

A separate three-file check measured the bundled Node process only. With one SSE subscriber it used 0.04 CPU seconds in 70 seconds. After disconnection and a two-second settling period, a 20-second trace recorded no Git launches and no measurable Node CPU delta. This excludes the native process, WebKit and child Git CPU. Follow the [macOS energy procedure](desktop.md#manual-validation) for the release measurement.

Scale regressions also check rejection of file 501 and exact wording in a 1,000-comment batch. Diff rendering is paged, but the compatibility response still carries complete review metadata. Record the fixture and machine when comparing results.

## Accessibility and browser checks

Test keyboard-only paths in both themes with reduced motion. At 390, 768, 1024, 1280 and 1440 px, move between gutter lines and sides, extend a range with Shift, comment on the selection, open the feedback rail or drawer and dismiss with Escape. Verify visible focus, return to the trigger, skip links, status announcements, horizontal overflow and zoom. Check that an incoming edit requires a fresh preview and that refresh focuses its text. Run axe on onboarding, an active checkout, sample review and cycle, feedback and prompt dialogs. Inspect incomplete findings manually, including contrast, and repeat with VoiceOver.

On 2026-12-12, the 0.5.0 release build passed 141 core and 190 UI tests on a clean installation with Node 24.22.2. Strict type checking, the production build, both npm audits, three packaged tests and the benchmarks above passed. The extracted ZIP matched the tested app and passed strict signature verification. Vite warned about the lazy PDF and ExcelJS chunks. Installation reported deprecated transitive packages `lodash.isequal` and `whatwg-encoding`.

Chromium exercised both appearances, all five line-selection widths, image comparison, mode and link changes, missing newlines and draft persistence. Targeted axe-core 4.14.1 WCAG A/AA scans reported no outstanding automated violations on the onboarding, active review, sample review, cycle dialog, feedback and prompt screens after label fixes. Playwright WebKit against the packaged backend restored a saved line comment, detected another tab's instruction edit, refreshed the preview, returned keyboard focus and swapped text in the utility window.

Automated tests cover two-client publication on both HTTP routes, immutable batches and revocation. The interactive publication click was not performed. These checks leave [native window testing, VoiceOver, sleep/wake and process-group energy](desktop.md#manual-validation) open. See [Verify Ordiff](https://github.com/Pittawat2542/ordiff/actions/workflows/verify.yml) for hosted results.
