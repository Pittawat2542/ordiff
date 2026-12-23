# Developing Ordiff

Ordiff uses React, TypeScript, Vite and Tailwind CSS. The browser and Mac app share a local Node.js backend. Use the [MCP tools](mcp.md) for integrations. The UI and HTTP routes ship together and can change together.

## Run the workspace

Follow the [browser setup](../README.md#browser-development) and [try the sample review](../README.md#try-a-review-without-a-repository). Vite serves the UI and API on port 5173. To test a production build, stop the dev server with Ctrl+C and run `npm run build && npm run preview`. Both use this checkout’s `.ordiff/` directory.

### Test with isolated data

For import, cleanup and recovery tests, build the UI and start the backend on a free port with a temporary data directory.

```sh
npm run build &&
  data_dir="$(mktemp -d)" &&
  printf 'Test data in %s\n' "$data_dir" &&
  ORDIFF_DATA_DIR="$data_dir" ORDIFF_PORT=0 node server/desktop.js
```

**Keep `ORDIFF_DATA_DIR` set.** Otherwise the backend opens your desktop data. Keep stdin open, load the printed `url` in a fresh browser profile and use a disposable Git checkout. Ctrl+C stops the server. The printed directory retains test data until you remove it.

### Dependency updates

Run `npm ci` before packaging. Keep both lockfiles and the ExcelJS overrides for glob, unzipper and uuid in sync. Test real XLSX files after updates.

[Desktop preparation](../scripts/desktop-prepare.mjs) bundles selected server exports from the installed packages. Update its entry list when server imports change. Vite writes dependency licenses to `runtime/node_modules/LICENSE.md`.

## Source layout

| Area | Start here |
| --- | --- |
| Routes, shortcuts and focus | [routes.ts](../src/routes.ts), [App.tsx](../src/App.tsx), [components](../src/components/) |
| Navigation, filters, progress and Undo | [review.ts](../src/review.ts), [use-review.ts](../src/hooks/use-review.ts) |
| Comments, autosave and prompt approval | [feedback.ts](../src/feedback.ts), [use-feedback.ts](../src/hooks/use-feedback.ts), [shared/prompt.js](../shared/prompt.js) |
| Diffs, previews and line selection | [diff-view.tsx](../src/diff-view.tsx), [diff-text.tsx](../src/components/diff-text.tsx), [use-line-gutter.ts](../src/hooks/use-line-gutter.ts) |
| Git capture and source access | [git.js](../server/git.js), [files.js](../server/files.js), [source-lines.js](../server/source-lines.js) |
| HTTP routes and validation | [api.js](../server/api.js), [cycle-api.js](../server/cycle-api.js), [contracts.js](../shared/contracts.js) |
| Checkout selection, persistence and locking | [workspace.js](../server/workspace.js), [review-store.js](../server/review-store.js), [data-lock.js](../server/data-lock.js) |
| MCP, plan schemas and offline delivery | [mcp.js](../server/mcp.js), [schema.js](../server/schema.js), [handoff-queue.js](../server/handoff-queue.js) |

## Rendering

Keep the two revisions independent. A failure or retry in one pane must preserve the other pane’s content, zoom, page and worksheet.

- Highlight each side separately with Lowlight to preserve multiline syntax. Whitespace hiding affects display only. Diff pages show up to 500 rows, full-file pages 200 lines. Search navigates up to 20,000 matches per section and highlights 128 at once.
- Render Markdown without raw HTML. Load only referenced repository images through the local API. Keep the PDF.js worker, cMaps, fonts and WebAssembly assets aligned with the installed version.
- DOCX and XLSX share one parser module between the worker and main-thread fallback. Disable external files and embedded style maps in Mammoth. Sanitize HTML with the browser Sanitizer API or DOMPurify. Keep only supported embedded raster images. A separate bounded Node worker extracts legacy DOC text.

See [preview formats and limits](../README.md#preview-files).

## Local interfaces and persistence

Keep the service on loopback and enforce same-origin checks. Writes use resource IDs and expected revisions. Handle conflicts (409), evicted source (410), size limits (413) and invalid comparisons (422).

| Interface | Contract |
| --- | --- |
| `GET /api/events` | Server-sent events identify the resource and revision within a backend session. Reload durable state on reconnect or missed revisions. |
| `POST /api/cycle` | Match the response to `clientMutationId`. A matching `knownSnapshotId` returns `reviewUpdate` with reusable source. Other clients receive a full `workspace`. |
| `GET /api/directories` | Accepts `path` (default `~`) and `showHidden=true`. Returns the canonical path, parent, home, breadcrumbs and one sorted level of folders including directory symlinks. No Git scan or selection change. |
| `POST /api/recent-repositories/remove` | Accepts `{ path }`. Hides the checkout and preserves its active review. `recentRepositories` holds ten canonical roots. The separate `repositories` registry tracks comparisons and unread activity. |
| `GET /api/file` | Requires an authorized `sectionId`, exact `version` and `side`. Use `format=text` for DOC and `resource` for a referenced Markdown image. |

While clients subscribe, the detector normally checks Git every five seconds. It captures changed signatures and periodically verifies unchanged ones. Each outage emits one `scan-failed` notice. Manual refresh remains available. Background captures never advance the active pass.

Read original bytes from Git blobs and verify working bytes against the captured hash. Reject stale versions, symlink targets and paths outside the checkout. Retain attachment, no-store and sandbox headers. The [native folder picker](desktop.md#lifecycle-and-storage) grants no general filesystem or shell access.

## Snapshot and feedback contracts

- Git mode and type affect section identity and pass matching. Capture symlink targets as text. `noNewline` belongs to the preceding row and consumes no line number. Recover missing markers from retained 0.4.0 text when possible. Rescan for missing modes or link targets.
- Only the active snapshot receives its comparison’s current pass. Other captures may return `cycle.pass: null`. Use the displayed pass ID and expected decision revision. Line references preserve the side, inclusive coordinates and original quote after reassignment.
- Call [publicationInput](../shared/prompt.js) on the displayed preview. Both `POST /api/feedback-batches` and `batch.publish` require `commentIds`, `includeGeneral` and `previewDigest`. The digest covers the checkout, comparison, reset, pass, snapshot, selected records, included instructions, revisions and rendered Markdown.
- The server rebuilds the selection during the serialized write. On a missing or stale digest (409), show a fresh preview and require approval again. Never retry approval automatically. The digest detects stale content and provides no authentication. Readers see the immutable batch only after persistence.

## Review storage and recovery

One backend owns each [data directory](../README.md#local-state). For `DATA_LOCKED`, stop the other process. Before a backup, stop Ordiff and its adapters. Preserve the whole directory and the original browser or WebKit profile. [Restore with the matching app version](desktop.md#upgrade-from-040-and-roll-back).

| Location | Contents |
| --- | --- |
| `workspace.json` (schema 2) | Checkout registry, last selection and unread activity. Migration saves older unversioned state as `workspace.json.v1.backup`. |
| `reviews/<path hash>/` | Per-worktree `metadata.json` (schema 1) and immutable `snapshots/` |
| `reviews/blobs/` | Source shared across checkouts |
| `handoffs/inbox.sqlite` | Queued deliveries while the app is closed |
| Browser or WebView profile | Navigation, appearance and pending drafts |

Writes persist source before atomically replacing review metadata. After an interruption, startup restores the committed pass and snapshot together and repairs the workspace index. Unsupported schemas remain untouched. [Recovery tests](../tests/workspace-recovery.test.js) use a [0.4.0 fixture](../tests/fixtures/v0.4.0-review.json).

### Storage limits

Ordiff targets ten snapshots per repository within a shared 512 MiB budget based on serialized size. Each capture allows 500 changed files, 64 MiB of full text and 2 MiB per revision. Cleanup protects active and latest snapshots, pending proposals, unsubmitted captures within their renewable 30-minute lease and shared blobs. Decisions, quotes and published batches survive source eviction.

For `STORAGE_LIMIT`, keep working on the saved review and [clear historical source](../README.md#local-state). If necessary, clear eligible source in another checkout or narrow the diff. A confirmed repository reset erases that checkout’s reviews and drafts. The reset ID blocks delayed writes from restoring them.

### Draft conflicts

Edits save after 400 ms or when the editor loses focus. The local `.draft` entry retains pending text and expected revisions until the server confirms the save.

**Use latest** discards pending edits. **Save as new comments** creates separate comments and appends pending general instructions to the saved instructions.

Legacy progress imports into the matching pass. Mismatches remain in history. Older drafts keep text beyond the 50,000-character editing limit. Copy long or skipped drafts from **Show original drafts** before shortening them or clearing the profile.

## Verification

Run `npm test` for core and UI tests, then `npm run build` for strict type checking and production assets. Integration tests use temporary Git repositories, loopback ports, workers and a real MCP subprocess. [CI](../.github/workflows/verify.yml) also runs audits and verifies the macOS bundle.

For focused checks, pass test files directly to the runner.

```sh
node --import tsx --test tests/integration.test.js tests/review-cycle.test.js
npm run test:ui -- tests/ui/app.test.tsx tests/ui/review-cycle.test.tsx
```

After [building the Mac app](desktop.md#build-and-install), `npm run desktop:verify` checks packaged resources, signatures, a staged upgrade, Git, MCP, offline delivery, Word extraction, Markdown images and shutdown.

## Performance budgets

On an idle Apple Silicon Mac, run `npm run desktop:benchmark` after verifying the bundle. Each launch starts a fresh bundled Node process with temporary data and warm filesystem caches. Startup ends at the first complete workspace response. Measure native window creation, paint and [energy use](desktop.md#manual-validation) separately.

Local results on 2026-12-23 use Node 24.22.2 on one Mac. Timings are medians of three runs per build. The baseline is `5f6d7c2` with its original dependencies. The optimized build is `206ef56`.

| Workload | Target | Baseline | Optimized |
| --- | --- | --- | --- |
| Packaged JavaScript | ≤5,817,519 bytes | 11,635,038 bytes | 5,566,454 bytes |
| Empty startup, median of five | ≤300 ms | 58.4 ms | 59.4 ms |
| Restore a plan over 40 untracked files, median of five | ≤1,000 ms | 516.4 ms | 157.3 ms |
| Capture 500 untracked files including a 20,000-line diff | ≤10 s | 4,650.4 ms | 328.3 ms |
| Save 20 decisions with `knownSnapshotId`, p95 | ≤200 ms without resending the diff | 1.5 ms | 1.5 ms |
| Native process group idle, 300 seconds foreground and 300 minimized | <1% of one core per interval | Pending | Pending |

The size check sums uncompressed `.js`, `.mjs` and `.cjs` files under `Contents/Resources/runtime`, including dependencies. It excludes Node, the native shell and other assets.

For navigation, prompts and paged reads, run `node --import tsx tests/review-performance.mjs` with the same script and Node version in both checkouts. It reports first and warm timings separately, excluding HTTP and browser rendering.

## Accessibility and browser checks

- At 390, 768, 1024, 1280 and 1440 px, test both themes, reduced motion, keyboard navigation, selections and comments. Check drawers, Escape, focus return, skip links, announcements, overflow and zoom.
- Cover empty and completed reviews, long paths, stale plans and preview failures. Verify each comparison pane’s controls independently. Change feedback in another window and confirm that refreshing a stale preview focuses its text.
- Run axe on onboarding, live and sample reviews, review cycles, feedback and prompts. Inspect incomplete results and contrast manually. Repeat with VoiceOver. See the [release validation record](releases.md#050-package-verification).
