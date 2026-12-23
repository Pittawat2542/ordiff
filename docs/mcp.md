# Connect an agent to Ordiff

Use the Model Context Protocol (MCP) to propose a reading order or share published feedback. An agent can inspect a fresh Git snapshot without changing your active review. Only you can accept replacement plans, mark code reviewed or resolve comments.

## Setup

1. Open Ordiff on [macOS](desktop.md) or [start the browser workspace](development.md#run-the-workspace).
2. Choose **Connect agent**. Copy the command, arguments and environment into your MCP client. Use one configuration for all checkouts.
3. Restart the client and [verify the connection](#verify-the-connection).

Your client launches the local stdio server without an API key. In browser development, the configuration looks like this. Use the exact paths from Ordiff.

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

The Mac app uses its bundled Node and server on port 47831. Copy the configuration again if you move the app, change data directories or lack `ORDIFF_DATA_DIR` for offline delivery. `ORDIFF_URL` requires HTTP on `127.0.0.1`, `localhost` or `[::1]`.

## Verify the connection

Open a checkout with changes. Confirm your client lists the [five tools](#tools), then give your agent this request with the correct path.

> Call `get_review_context` with `repositoryPath` set to `/absolute/path/to/checkout`. Return only `repo`, `snapshotId`, `reviewingOlderSnapshot` and the paths from `sections`. Stop before submitting a plan.

Check that `repo` matches your worktree. If `sections` is empty, check the selected comparison. Choose **Working changes** for local edits. If `reviewingOlderSnapshot` is true, the active review shows a different snapshot.

To request a plan, continue in the same conversation.

> Read that capture with `includeDiff` enabled. Group related sections by behavior and explain what to check. Call `submit_review_plan` with the original `captureRef`.

| Status | Next step |
| --- | --- |
| `accepted` | Open the checkout in the switcher and follow the new behaviors. |
| `pending-human-acceptance` | Preview the proposal and decide whether to accept it. |
| `queued` | Launch Ordiff to import the saved snapshot and plan. |

If tools are missing, repeat [setup](#setup). For missing handoffs, check both environment values. The Mac app and development server use separate inboxes.

## Tools

Use tool discovery for schemas. Treat all IDs as opaque and ignore unfamiliar optional result fields.

### Compatibility with 0.4.0

The five tool names and inputs still work. Restart the adapter after upgrading. Corrected Git modes, link targets and final-newline markers can change IDs even without new edits. Read fresh context before replacing a plan. Existing plans and feedback retain their original references.

### `get_review_context`

Pass the absolute `repositoryPath`. Subdirectories resolve to the worktree root. Ordiff captures the saved comparison, defaulting to working changes. Without a path or `repositoryId`, a fresh capture requires one unambiguous checkout in the running app.

The result includes `captureRef`, `version` (also `snapshotId`), resolved revisions and section IDs. The running app also supplies `repositoryId` and `comparisonId`. Use these IDs to target a saved comparison.

To reread one hunk, copy both fields of `captureRef` into the top level and use an ID from `sections`. Omitting `snapshotId` captures again.

```json
{
  "repositoryPath": "/absolute/path/to/checkout",
  "snapshotId": "captured_snapshot_id",
  "includeDiff": true,
  "sectionIds": ["section_id"]
}
```

- `includeDiff` and `includePlan` default to false. Request up to 100 `sectionIds` at once. Reduce the selection if the result exceeds 2 MiB.
- Binary sections describe the change without sending bytes. Optional `modes.before` and `modes.after` identify executables (`100755`), symbolic links (`120000`) or an absent side (`null`). Link text names the target without following it.
- `noNewline: true` marks the last line on the side indicated by its coordinates, or both sides for context. It adds no line number.

### `submit_review_plan`

Pass the original `captureRef` and ordered groups. Older clients can supply `version` and `repositoryPath` instead.

```json
{
  "captureRef": {
    "repositoryPath": "/absolute/path/to/checkout",
    "snapshotId": "captured_snapshot_id"
  },
  "groups": [{
    "title": "Prevent empty tasks",
    "description": "Validation and its consumers",
    "sections": ["section_id"],
    "explanations": {"section_id": "Check the empty input path."}
  }]
}
```

Submit 1–100 groups with 1–500 distinct section IDs each. Limit titles to 160 characters, descriptions to 1,000 and each explanation to 2,000. Explain only sections in that group. Shared sections count once and ungrouped sections stay visible.

Ordiff validates the captured IDs without refreshing Git. Only a first plan for the active snapshot applies immediately. Replacements preserve decisions, comments and plan history. Identical retries return the same receipt.

### `list_feedback_batches`

Feedback tools require the running app. Use `repositoryId` and `comparisonId` from the [handoff](#human-handoff) or supply `repositoryPath`. This tool lists published, unrevoked batches and the total count. `offset` defaults to 0 and `limit` defaults to 100 (range 1–100). Drafts stay private.

### `get_feedback_batch`

Supply `batchId` to read the selected comment revisions, anchors, instructions and snapshot references. Later edits and deletions leave the published copy intact.

### `report_feedback_outcomes`

Send `batchId`, the inspected `snapshotId`, a unique `clientMutationId` (1–160 characters) and up to 100 `outcomes`. Each entry requires a published `commentId`, an `explanation` (up to 4,000 characters) and an `outcome` of `addressed`, `not-addressed` or `needs-clarification`. Optionally include up to 100 `sectionIds` from the inspected snapshot.

Retry the identical payload with the same mutation ID. Only `addressed` updates a matching, unresolved comment revision. Reports on earlier revisions remain in history.

## Human handoff

1. In **Build prompt**, select files and instructions. Opt in to resolved comments if needed. Split batches over 2 MiB by file.
2. Check the preview and choose **Publish to MCP**. If the review or selection changed, choose **Refresh preview** and check again.
3. Choose **Copy instruction** and paste it into your agent. After relaunch, recover it under **Build prompt → Published batch**.
4. Inspect reported changes, then resolve or reopen comments. Choose **Changes available → Review update** to start a new pass and reconfirm reviewed sections.

**Review storage → Published feedback → Revoke access** blocks future reads and removes the instruction. Agents can retain copies they already read.

## Local behavior and limits

Ordiff reads local Git history without fetching or editing files. Captures support 500 changed files, 2 MiB of full text per revision and 64 MiB per snapshot.

With Ordiff closed, the adapter can capture an absolute checkout path and queue a plan. The 512 MiB inbox retains pending deliveries until import, even if the checkout disappears. Unsubmitted captures have a renewable 30-minute lease. If a capture expires, read fresh metadata and rebuild the plan with the new IDs.

See [storage and recovery](development.md#review-storage-and-recovery) for data retention.

## Verification

Run `npm test` for the live stdio workflow and `npm run desktop:verify` after a Mac build for offline delivery and retries. Both require a loopback port. See [development checks](development.md#verification).
