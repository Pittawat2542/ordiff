# Connect an agent to Ordiff

Ordiff's local MCP stdio server lets an agent capture a fresh snapshot independently of the diff displayed in the app and propose an ordered review path. It uses the official MCP TypeScript SDK. Human review decisions remain in the interface.

## Setup

For the installed macOS app, open Ordiff and use **Connect agent** to copy its configuration. It references the bundled Node executable and MCP module in `Ordiff.app`, with `ORDIFF_URL=http://127.0.0.1:47831`. Copy the configuration again after upgrading to multi-repo support. It includes the data directory used for offline delivery. Moving the app requires copying its configuration again.

For browser development:

1. With Node.js 22.13 or later and Git installed, run `npm ci`, then `npm run dev` in this checkout. The app and local API share port 5173. A built app started with `npm run preview` supports the same API.
2. Click **Connect agent** in the toolbar and copy the configuration into your MCP client. The dialog contains the exact Node executable and server path for this machine.
3. Reload the MCP client and [verify the connection](#verify-the-connection) before requesting a plan.

The configuration follows this shape. Replace the example paths with the exact values from the app:

```json
{
  "mcpServers": {
    "ordiff": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/ordiff-ui/server/mcp.js"],
      "env": {
        "ORDIFF_URL": "http://127.0.0.1:5173",
        "ORDIFF_DATA_DIR": "/absolute/path/to/ordiff-ui/.ordiff"
      }
    }
  }
}
```

Client configuration formats differ; use these command, arguments, and environment values in your client's MCP settings. No API key is required. Use the same configuration across checkouts. The client launches the stdio server; there is no remote MCP endpoint to publish.

## Verify the connection

Keep Ordiff open and select a checkout with changes. Confirm that your client lists the [five tools](#tools), then send it this request with your checkout path substituted.

> Call Ordiff’s `get_review_context` with `repositoryPath` set to `/absolute/path/to/checkout`. Return only `repo`, `snapshotId`, `reviewingOlderSnapshot` and the paths from `sections`. Stop before submitting a plan.

Check that `repo` matches the intended worktree root. An empty `sections` array means the captured comparison has no changes. If you expected local edits, check that **Working changes** is selected for that checkout. If `reviewingOlderSnapshot` is true, the app is displaying a different snapshot. Capturing context leaves that review in place.

To request a plan after this check, use the same conversation.

> Read the changed sections from that capture with `includeDiff` enabled. Group related changes by behavior, explain what to check in each section and submit the reading order with `submit_review_plan` using the original `captureRef`.

| Submission status | What to do in Ordiff |
| --- | --- |
| `accepted` | Open the checkout and follow the new behaviors. |
| `pending-human-acceptance` | Open the checkout and preview the proposal before deciding whether to accept it. |
| `queued` | Start the Ordiff instance that owns the configured data directory. It imports the handoff on launch. |

If tools are missing, copy **Connect agent** again and restart the client. If a queued plan never appears, check both `ORDIFF_URL` and `ORDIFF_DATA_DIR` against the app’s configuration. The desktop app and browser development server have separate inboxes.

## Tools

### Compatibility with 0.4.0

The same five stdio tool names and input shapes are supported. Keep using the configuration from **Connect agent** if the executable paths, loopback origin and data root have not changed. Restart the adapter after an upgrade. The packaged integration test exercises a `2025-11-25` initialization and both live and offline plan submission. Use tool discovery for input schemas. Ignore unknown optional result fields.

Treat checkout, comparison, snapshot, section and batch IDs as opaque. Use the `captureRef` from the exact context you inspected. An older capture may have omitted a mode, link target or final-newline marker. A fresh capture can therefore have different IDs even without another edit. Read the new context before proposing a replacement plan. Existing plans and feedback remain tied to their original snapshots.

### `get_review_context`

Pass `repositoryPath` for the checkout the agent is working in. Subdirectories resolve to their Git worktree root. Ordiff captures the saved comparison for that checkout, defaulting to working changes, and returns a `captureRef`, snapshot version, resolved revisions, and section IDs. When running, Ordiff also returns repository and comparison IDs. Use the same checkout and `snapshotId` to reread that capture. A pathless initial call needs one unambiguous checkout in the running app.

`includeDiff` and `includePlan` default to false. Pass up to 100 `sectionIds` to retrieve a subset. Responses are bounded to 2 MiB: read metadata first and request fewer sections if needed. Binary sections contain descriptions, not bytes. Retained source has a renewable 30-minute capture lease; historical payloads may later be evicted.

To read one hunk from the same capture, copy both fields from `captureRef` into the top level of the next `get_review_context` call and use an ID from `sections[].id`.

```json
{
  "repositoryPath": "/absolute/path/to/checkout",
  "snapshotId": "<captured snapshot ID>",
  "includeDiff": true,
  "sectionIds": ["<section ID>"]
}
```

Omitting `snapshotId` captures the checkout again. If a capture has expired, start with fresh metadata and rebuild the plan using the new section IDs.

Optional section `modes` gives Git modes for `before` and `after`, including executable files (`100755`) and symbolic links (`120000`). A missing side is null. Link text names the target. Ordiff never reads through the link to produce the diff. With `includeDiff`, `noNewline: true` on a line marks an unterminated last line. Use its old/new coordinates to identify the affected side or both sides. The marker has no separate line number.

### `submit_review_plan`

Pass the `captureRef` from the context response and ordered groups. Existing clients can still supply `version`.

```json
{
  "captureRef": {"repositoryPath": "/absolute/path/to/checkout", "snapshotId": "<captured snapshot ID>"},
  "groups": [{
    "title": "Prevent empty tasks",
    "description": "Validation and its consumers",
    "sections": ["<section ID>"],
    "explanations": {"<section ID>": "Check the empty input path."}
  }]
}
```

Groups contain 1–500 section references; there may be 1–100 groups. Titles are limited to 160 characters, descriptions to 1,000, explanations to 2,000. Explanations must reference sections in their group. IDs are validated against the captured snapshot, without refreshing Git. Identical submissions are idempotent.

A plan applies immediately only when it targets the visible snapshot and no plan exists. Otherwise it becomes a proposal for human preview and acceptance. Replacement plans retain review decisions, comments, and previous plan revisions. Sections can appear in multiple groups but count once; uncovered sections remain visible. Agents cannot accept proposals or mark sections reviewed.

The first successful submission makes the checkout available in the switcher. With Ordiff closed, the adapter stores the captured source and plan in the local handoff inbox and returns a `queued` status and receipt. Reopening imports the original snapshot, even if the checkout has moved or been deleted. Receipts identify a snapshot and plan across retries. The inbox allows 512 MiB of captured payloads and plans. Pending submissions stay until imported. Unsubmitted captures have a 30-minute lease.

Feedback tools require the running app. Use the repository and comparison IDs in the copied handoff instruction when reading a batch or reporting outcomes.

### `list_feedback_batches`

Lists published, non-revoked batch metadata for the selected comparison. Unpublished comments and draft text are not exposed.

### `get_feedback_batch`

Reads a published batch by ID, including immutable selected comment revisions, original anchors, general instructions, and snapshot references. Edits or deletion of the source comments do not change this batch. Revocation blocks future retrieval; it cannot erase an agent's earlier read.

### `report_feedback_outcomes`

Pass the repository and comparison IDs, `batchId`, the inspected `snapshotId`, a unique `clientMutationId` and up to 100 `outcomes`. Each outcome names a published `commentId`, an `outcome` of `addressed`, `not-addressed` or `needs-clarification`, and an `explanation`. Include relevant `sectionIds` if useful. The server looks up the published comment revision. Retry the identical payload with the same mutation ID. Addressed reports update only the matching current comment revision. Reports against earlier revisions remain historical. Only a human can resolve feedback.

## Human handoff

1. Write file, section, or selected-line comments. Intent (Change/Keep/Note) is independent of status (Open/Addressed/Resolved).
2. Open **Build prompt** and select files and instructions. Resolved comments are opt-in. Check the preview and choose **Publish to MCP**. If another client changed the selection or review, choose **Refresh preview**, reread the new text and approve it again. The batch is limited to 2 MiB. Split larger selections by file.
3. Choose **Copy instruction** and paste it into your agent. Ordiff does not launch or message the agent. After relaunch, reopen **Build prompt** and choose a **Published batch** to recover an instruction. **Review storage → Published feedback → Revoke access** removes that instruction and blocks future reads. It cannot recall prior copies.
4. After the agent reports outcomes, inspect current code and resolve or reopen comments in the feedback panel.
5. When **Changes available** appears, choose **Review update** to activate the captured snapshot and begin a new pass. Unchanged previously reviewed sections still need confirmation.

## Local behavior and limits

Git remains read-only. Comparisons support working changes (including staged, unstaged, and non-ignored untracked files), branch merge-base comparisons, and exact commit comparisons. Remote-tracking refs must already exist locally: Ordiff never fetches. Multiple or missing merge bases require an explicit commit comparison.

A visible review client enables shared background detection. Lightweight checks normally run every five seconds. A signature change triggers a capture, and unchanged signatures are rechecked about once a minute. The detector backs off after failures and stops when the last subscriber disconnects. New contents await human activation. Reconnect resynchronizes resource state.

Review data lives under `.ordiff/reviews/` in development and `~/Library/Application Support/Ordiff/reviews/` on desktop. Workspace selection remains in `workspace.json`. Sample reviews stay isolated in browser storage. See [storage and recovery](development.md#review-storage-and-recovery).

All access remains loopback and same-origin. `ORDIFF_URL` must use HTTP with `127.0.0.1`, `localhost`, or `[::1]`. Snapshot capture is limited to 500 changed files, 2 MiB full text per file, and 64 MiB full text per snapshot. Larger files retain supported diff/preview fallbacks with explicit availability messages.

## Verification

`npm test` exercises temporary Git repositories, persistence and conflicts, a real stdio MCP handshake, fresh context without activation, plan proposals, immutable batches, and outcome reports. Integration tests bind a loopback port. See [the development guide](development.md#verification).
