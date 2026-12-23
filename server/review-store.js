import { sourceLines } from "./source-lines.js";
import {
  feedbackFiles,
  formatPrompt,
  MAX_GENERAL_LENGTH,
  publicationInput,
} from "../shared/prompt.js";
import { randomUUID, createHash } from "node:crypto";
import {
  readFile,
  mkdir,
  writeFile,
  rename,
  rm,
  readdir,
} from "node:fs/promises";
import { join, dirname } from "node:path";

const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
const now = () => new Date().toISOString();
export const isReadAction = (action) =>
  ["batch.get", "batch.list", "history", "pass.changes"].includes(action);
export const activePass = (comparison) =>
  comparison?.passes.findLast((p) => p.id === comparison.activePassId);
const batchSummary = ({ comments, markdown, general, ...batch }) => ({
  ...batch,
  count: comments.length,
});
export function cycleError(status, code, message, extra = {}) {
  return Object.assign(new Error(message), { status, code, ...extra });
}
const fail = (status, code, message, extra) => {
  throw cycleError(status, code, message, extra);
};
const revision = (record, expected) => {
  if ((record?.revision || 0) !== expected)
    fail(
      409,
      "REVISION_CONFLICT",
      "This record changed in another window. Your draft has been kept.",
      { currentRevision: record?.revision || 0, current: record },
    );
};
// More than one candidate makes the pairing ambiguous, in either direction.
function recordCandidate(index, key, value) {
  if (!index.has(key)) index.set(key, value);
  else if (index.get(key) !== value) index.set(key, null);
}

function byContent(sections) {
  const index = new Map();
  for (const section of sections) {
    // Link replacements may have a binary side with no visible lines.
    // Both link and binary IDs include the complete revision hashes.
    const link =
      section.modes?.before === "120000" || section.modes?.after === "120000";
    const fingerprint =
      section.binary || link
        ? section.id
        : digest([
            section.path,
            section.modes,
            section.lines.map((l) => [l.type, l.text, !!l.noNewline]),
          ]);
    recordCandidate(index, fingerprint, section.id);
  }
  return index;
}

function* sourceRows(section) {
  // Binary, metadata-only and whole-file additions have no source rows.
  // Reserve zero for them, retaining the same ambiguity checks as text.
  let hasRows = false;
  for (const line of section.lines) {
    if (line.old == null) continue;
    hasRows = true;
    yield line.old;
  }
  if (!hasRows) yield 0;
}

// The history cleaner can discard a prior pass, but all current comparisons
// and updates that can still be opened must keep their source.
function pinnedSnapshots(data, { clearingHistory = false } = {}) {
  const ids = new Set([data.activeSnapshotId]);
  const historical = new Set();
  for (const comparison of Object.values(data.comparisons)) {
    if (clearingHistory)
      for (const pass of comparison.passes) historical.add(pass.snapshotId);
    ids.add(comparison.latestSnapshotId);
    ids.add(activePass(comparison)?.snapshotId);
    for (const proposal of comparison.proposals)
      if (proposal.status === "pending") ids.add(proposal.snapshotId);
  }
  // Explicit cleanup may retire a previous pass immediately. An agent can
  // still be preparing a plan for a capture that has never become a pass.
  const now = Date.now();
  for (const [id, until] of Object.entries(data.leases || {}))
    if (until > now && !historical.has(id)) ids.add(id);
  return ids;
}
export function matchSections(previous, current) {
  const matches = {},
    used = new Set();
  const originals = previous?.sections || [];
  const previousByContent = byContent(originals);
  for (const [fingerprint, id] of byContent(current.sections)) {
    const previousId = previousByContent.get(fingerprint);
    if (id && previousId) {
      matches[id] = { previousId, kind: "unchanged" };
      used.add(previousId);
    }
  }
  // Index remaining hunks by source coordinate. A split or merged range
  // cannot establish a unique correspondence, even if it shares a line.
  const byPath = new Map();
  for (const section of originals) {
    if (used.has(section.id)) continue;
    if (!byPath.has(section.path)) byPath.set(section.path, new Map());
    const rows = byPath.get(section.path);
    for (const n of sourceRows(section)) recordCandidate(rows, n, section.id);
  }
  const forward = new Map(),
    reverse = new Map();
  for (const section of current.sections) {
    const rows = byPath.get(section.path);
    if (matches[section.id] || !rows) continue;
    for (const n of sourceRows(section)) {
      if (!rows.has(n)) continue;
      const old = rows.get(n);
      recordCandidate(forward, section.id, old);
      if (old) recordCandidate(reverse, old, section.id);
    }
  }
  for (const [id, previousId] of forward) {
    if (previousId && reverse.get(previousId) === id) {
      matches[id] = { previousId, kind: "modified" };
      used.add(previousId);
    }
  }
  return {
    matches,
    removed: originals
      .filter((s) => !used.has(s.id))
      .map((s) => ({ id: s.id, path: s.path, symbol: s.symbol })),
  };
}
function newPass(snapshot, previous = null) {
  return {
    id: randomUUID(),
    snapshotId: snapshot.version,
    previousPassId: previous?.id || null,
    createdAt: now(),
    decisions: {},
    checks: {},
    planRevision: 0,
    groups: [],
    planHistory: [],
  };
}

// Snapshot payloads and replay results are immutable. Replace index entries
// on writes and keep readers on the committed records until persistence.
function draftRecords(data) {
  return {
    ...data,
    snapshots: { ...data.snapshots },
    comparisons: { ...data.comparisons },
  };
}

function evictedSnapshot(snapshot) {
  return {
    ...snapshot,
    evicted: true,
    files: [],
    sections: snapshot.sections.map(({ lines, ...rest }) => rest),
  };
}

// v0.4 saved source text but omitted Git's no-newline marker. Recover it
// in memory only, keeping persisted hunk IDs valid for existing decisions.
function restoreLineEndings(snapshot) {
  const endings = new Map();
  for (const file of snapshot.files || []) {
    if (!file.id) continue;
    for (const side of ["before", "after"]) {
      const text = file[`${side}Text`];
      if (file[side]?.mode || !text || text.endsWith("\n")) continue;
      const last = endings.get(file.id) || {};
      last[side === "before" ? "old" : "new"] = text.split("\n").length;
      endings.set(file.id, last);
    }
  }
  if (!endings.size) return;
  for (const section of snapshot.sections) {
    const last = endings.get(section.fileId);
    if (!last) continue;
    for (const line of section.lines)
      if ((last.old && line.old === last.old) || (last.new && line.new === last.new))
        line.noNewline = true;
  }
}

export class ReviewStore {
  #saved = new WeakMap();
  #sizes = new WeakMap();
  #changes = new WeakMap();
  #pendingCleanup = new Set();

  constructor(stateFile, limits = {}) {
    this.limits = {
      maxSnapshots: 10,
      maxBytes: 512 * 1024 * 1024,
      leaseMs: 30 * 60 * 1000,
      ...limits,
    };
    this.root = stateFile ? join(dirname(stateFile), "reviews") : null;
    this.records = new Map();
  }
  async load(path) {
    if (this.records.has(path)) return this.records.get(path);
    let data;
    if (this.root)
      try {
        data = JSON.parse(
          await readFile(
            join(this.root, digest(path), "metadata.json"),
            "utf8",
          ),
        );
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    if (data && data.schemaVersion !== 1)
      fail(
        409,
        "UNSUPPORTED_SCHEMA",
        "This review store needs a compatible Ordiff version. It has not been changed.",
      );
    data ||= {
      schemaVersion: 1,
      repository: { id: randomUUID(), path },
      comparisons: {},
      snapshots: {},
      imports: {},
      mutations: {},
    };
    const retired = new Set();
    if (this.root)
      for (const [id, metadata] of Object.entries(data.snapshots)) {
        if (metadata.evicted) {
          retired.add(id);
          this.#saved.set(metadata, metadata);
          continue;
        }
        try {
          const snapshot = JSON.parse(
            await readFile(
              join(this.root, digest(path), "snapshots", `${id}.json`),
              "utf8",
            ),
          );
          for (const file of snapshot.files || [])
            for (const side of ["before", "after"])
              if (file[`${side}TextHash`])
                file[`${side}Text`] = await readFile(
                  join(this.root, "blobs", file[`${side}TextHash`] + ".txt"),
                  "utf8",
                );
          restoreLineEndings(snapshot);
          data.snapshots[id] = snapshot;
          this.#saved.set(snapshot, metadata);
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
          // A missing source may be recoverable. Keep the original metadata
          // on disk until the user clears it or the source is recaptured.
          const unavailable = { ...metadata, evicted: true };
          data.snapshots[id] = unavailable;
          this.#saved.set(unavailable, metadata);
        }
      }
    if (retired.size) {
      // A crash can leave a retired payload after its metadata commit. Queue
      // only files still present and wait for the next serialized write.
      const directory = join(this.root, digest(path), "snapshots");
      try {
        for (const name of await readdir(directory)) {
          if (!name.endsWith(".json")) continue;
          const id = name.slice(0, -5);
          if (retired.has(id)) this.#pendingCleanup.add(join(directory, name));
        }
      } catch {
        /* Cleanup is optional and must not block reopening a review. */
      }
    }
    this.records.set(path, data);
    return data;
  }
  #bytes(snapshot) {
    const cached = this.#saved.get(snapshot)?.bytes ?? this.#sizes.get(snapshot);
    if (cached !== undefined) return cached;
    const bytes = Buffer.byteLength(JSON.stringify(snapshot));
    this.#sizes.set(snapshot, bytes);
    return bytes;
  }

  async #writeSnapshot(directory, snapshot) {
    await mkdir(join(this.root, "blobs"), { recursive: true });
    await mkdir(join(directory, "snapshots"), { recursive: true });
    const file = join(directory, "snapshots", `${snapshot.version}.json`);
    const payload = {
      ...snapshot,
      files: structuredClone(snapshot.files || []),
    };
    for (const f of payload.files)
      for (const side of ["before", "after"])
        if (typeof f[`${side}Text`] === "string") {
          const text = f[`${side}Text`],
            hash = createHash("sha256").update(text).digest("hex");
          try {
            await writeFile(join(this.root, "blobs", hash + ".txt"), text, {
              mode: 0o600,
              flag: "wx",
            });
          } catch (e) {
            if (e.code !== "EEXIST") throw e;
          }
          f[`${side}TextHash`] = hash;
          delete f[`${side}Text`];
        }
    await writeFile(`${file}.tmp`, JSON.stringify(payload), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  }

  async persist(data) {
    await this.retain(data);
    const directory =
      this.root && join(this.root, digest(data.repository.path));
    const metadata = { ...data, snapshots: {} };
    const changed = [];
    for (const [id, snapshot] of Object.entries(data.snapshots)) {
      const saved = this.#saved.get(snapshot);
      if (saved) {
        metadata.snapshots[id] = saved;
        continue;
      }
      if (directory && !snapshot.evicted)
        await this.#writeSnapshot(directory, snapshot);
      changed.push(id);
      metadata.snapshots[id] = {
        version: id,
        comparisonId: snapshot.comparisonId,
        capturedAt: snapshot.capturedAt,
        evicted: !!snapshot.evicted,
        bytes: this.#bytes(snapshot),
        sections: snapshot.sections.map((s) => ({
          id: s.id,
          path: s.path,
          symbol: s.symbol,
        })),
        files: [],
      };
    }
    if (directory) {
      const file = join(directory, "metadata.json");
      await writeFile(`${file}.tmp`, JSON.stringify(metadata), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    }
    for (const id of changed) {
      const snapshot = data.snapshots[id];
      this.#saved.set(snapshot, metadata.snapshots[id]);
      if (directory) {
        const file = join(directory, "snapshots", `${id}.json`);
        if (snapshot.evicted) this.#pendingCleanup.add(file);
        else this.#pendingCleanup.delete(file);
      }
    }
    if (!this.#pendingCleanup.size) return;
    // Cleanup follows the commit and cannot turn a committed write into a reported failure.
    try {
      // Keep the retired payload as the retry record until its unshared
      // blobs have been collected, even across a backend restart.
      await this.collectBlobs();
      for (const file of this.#pendingCleanup) await rm(file, { force: true });
      this.#pendingCleanup.clear();
    } catch {
      /* Retry garbage collection on the next commit. */
    }
  }
  async retain(data) {
    data.leases ||= {};
    const available = Object.values(data.snapshots)
      .filter((s) => !s.evicted)
      .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
    const pinned = pinnedSnapshots(data);
    let count = available.length,
      bytes = available.reduce((sum, s) => sum + this.#bytes(s), 0),
      otherBytes = 0;
    // A lower budget must not block metadata edits or explicit cleanup on
    // already retained source. Only new payloads can increase source usage.
    const addingSource = available.some((s) => !this.#saved.has(s));
    if (this.root && addingSource)
      try {
        for (const entry of await readdir(this.root)) {
          if (entry === digest(data.repository.path) || entry === "blobs")
            continue;
          try {
            const other = JSON.parse(
              await readFile(join(this.root, entry, "metadata.json"), "utf8"),
            );
            otherBytes += Object.values(other.snapshots)
              .filter((s) => !s.evicted)
              .reduce((sum, s) => sum + (s.bytes || 0), 0);
          } catch (e) {
            if (e.code !== "ENOENT") throw e;
          }
        }
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    for (const snapshot of available) {
      if (
        count <= this.limits.maxSnapshots &&
        bytes + otherBytes <= this.limits.maxBytes
      )
        break;
      if (pinned.has(snapshot.version)) continue;
      bytes -= this.#bytes(snapshot);
      count--;
      data.snapshots[snapshot.version] = evictedSnapshot(snapshot);
    }
    if (addingSource && bytes + otherBytes > this.limits.maxBytes)
      fail(
        413,
        "STORAGE_LIMIT",
        "Changes exceed the local storage limit. Clear historical source in Review storage or reduce the diff, then retry.",
      );
  }
  async collectBlobs() {
    if (!this.root) return;
    const candidates = new Set();
    for (const file of this.#pendingCleanup) {
      try {
        const payload = JSON.parse(await readFile(file, "utf8"));
        for (const f of payload.files || [])
          for (const side of ["before", "after"]) {
            const hash = f[`${side}TextHash`];
            if (/^[a-f0-9]{64}$/.test(hash)) candidates.add(hash);
          }
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
    if (!candidates.size) return;
    for (const entry of await readdir(this.root)) {
      if (entry === "blobs") continue;
      let metadata;
      try {
        metadata = JSON.parse(
          await readFile(join(this.root, entry, "metadata.json"), "utf8"),
        );
      } catch (e) {
        if (e.code === "ENOENT") continue;
        throw e;
      }
      if (metadata.schemaVersion !== 1)
        throw new Error("Cannot collect blobs from an unknown review schema.");
      for (const [id, s] of Object.entries(metadata.snapshots)) {
        if (s.evicted) continue;
        const payload = JSON.parse(
          await readFile(
            join(this.root, entry, "snapshots", `${id}.json`),
            "utf8",
          ),
        );
        for (const f of payload.files || [])
          for (const side of ["before", "after"])
            candidates.delete(f[`${side}TextHash`]);
        if (!candidates.size) return;
      }
    }
    for (const hash of candidates)
      await rm(join(this.root, "blobs", hash + ".txt"), { force: true });
  }
  comparison(data, snapshot) {
    const id = digest([
      data.repository.id,
      snapshot.comparison || { kind: "working-tree" },
    ]);
    data.comparisons[id] ||= {
      id,
      spec: snapshot.comparison || { kind: "working-tree" },
      passes: [],
      activePassId: null,
      feedback: { comments: [], general: "", revision: 0 },
      batches: [],
      reports: [],
      proposals: [],
    };
    return data.comparisons[id];
  }
  #compare(previous, current) {
    const cached = this.#changes.get(current);
    if (cached && cached.previousId === previous?.version)
      return cached.changes;
    const changes = matchSections(previous, current);
    this.#changes.set(current, { previousId: previous?.version, changes });
    return changes;
  }

  async capture(snapshot, activate = false, { preserveSelection = false } = {}) {
    const current = await this.load(snapshot.repo.path);
    const data = draftRecords(current);
    const stored = this.comparison(data, snapshot);
    const c = { ...stored, passes: [...stored.passes] };
    data.comparisons[c.id] = c;
    snapshot.comparisonId = c.id;
    snapshot.repositoryId = data.repository.id;
    if (
      !data.snapshots[snapshot.version] ||
      data.snapshots[snapshot.version].evicted
    )
      data.snapshots[snapshot.version] = structuredClone(snapshot);
    data.leases = {
      ...data.leases,
      [snapshot.version]: Date.now() + this.limits.leaseMs,
    };
    if (activate) {
      if (!preserveSelection || !data.activeSnapshotId)
        data.activeSnapshotId = snapshot.version;
      const previous = activePass(c);
      if (!previous || previous.snapshotId !== snapshot.version) {
        const pass = newPass(snapshot, previous);
        const prior = previous && data.snapshots[previous.snapshotId];
        if (prior && !prior.evicted && previous.groups.length) {
          const { matches } = this.#compare(
            prior,
            data.snapshots[snapshot.version],
          );
          const unchanged = new Map();
          for (const [id, match] of Object.entries(matches))
            if (match.kind === "unchanged")
              unchanged.set(match.previousId, id);
          pass.groups = (previous.groups || [])
            .map((g) => ({
              ...g,
              sections: g.sections
                .map((id) => unchanged.get(id))
                .filter(Boolean),
              explanations: {},
            }))
            .filter((g) => g.sections.length);
        }
        pass.needsUpdating = !!previous?.groups?.length;
        c.passes.push(pass);
        c.activePassId = pass.id;
      }
    }
    c.latestSnapshotId = snapshot.version;
    await this.persist(data);
    Object.assign(current, data);
    return this.decorate(snapshot);
  }
  async saveLegacyPlan(snapshot, groups) {
    const current = await this.load(snapshot.repo.path);
    const data = draftRecords(current);
    const c = data.comparisons[snapshot.comparisonId];
    const pass = activePass(c);
    if (pass?.snapshotId !== snapshot.version)
      fail(409, "PASS_CHANGED", "The active review pass changed.");
    const replacement = {
      ...pass,
      groups: structuredClone(groups),
      planRevision: pass.planRevision + 1,
      needsUpdating: false,
    };
    data.comparisons[c.id] = {
      ...c,
      passes: c.passes.map((p) => p === pass ? replacement : p),
    };
    await this.persist(data);
    Object.assign(current, data);
  }
  decorate(snapshot) {
    const data = this.records.get(snapshot.repo.path);
    if (!data) return snapshot;
    const c = this.comparison(data, snapshot);
    const active = activePass(c);
    const pass = active?.snapshotId === snapshot.version ? structuredClone(active) : null;
    const prior = pass && c.passes.find((p) => p.id === pass.previousPassId),
      previous = prior && data.snapshots[prior.snapshotId];
    const changes =
      previous && !previous.evicted
        ? this.#compare(previous, data.snapshots[snapshot.version] || snapshot)
        : { matches: {}, removed: [] };
    return {
      ...snapshot,
      repositoryId: data.repository.id,
      comparisonId: c.id,
      planStatus:
        pass?.groups.length
          ? pass.needsUpdating
            ? "stale"
            : "current"
          : snapshot.planStatus,
      groups: pass?.groups ?? snapshot.groups,
      cycle: {
        resetId: data.resetId ?? null,
        pass,
        feedback: structuredClone(c.feedback),
        history: c.passes.map((p) => ({
          id: p.id,
          snapshotId: p.snapshotId,
          createdAt: p.createdAt,
          reviewed: Object.values(p.decisions).filter(
            (d) => d.status === "reviewed",
          ).length,
          available: !data.snapshots[p.snapshotId]?.evicted,
        })),
        changes: structuredClone(changes),
        previousDecisions: prior ? structuredClone(prior.decisions) : {},
        latestSnapshotId: c.latestSnapshotId,
        proposals: structuredClone(
          c.proposals.filter((p) => p.status === "pending"),
        ),
        reports: structuredClone(c.reports),
        batches: c.batches.map(batchSummary),
        storage: {
          snapshots: Object.values(data.snapshots).filter((s) => !s.evicted)
            .length,
          bytes: Object.values(data.snapshots).reduce(
            (sum, s) => sum + (s.evicted ? 0 : this.#bytes(s)),
            0,
          ),
        },
      },
    };
  }
  // Internal readers can borrow immutable payloads. Clone before returning
  // them to callers who could mutate or retain the source.
  borrowSnapshot(path, id) {
    const snapshot = this.records.get(path)?.snapshots[id];
    if (!snapshot) fail(404, "NOT_FOUND", "Snapshot not found.");
    if (snapshot.evicted)
      fail(
        410,
        "HISTORY_EVICTED",
        "Historical source was cleared. Comments and review records are still available.",
      );
    return snapshot;
  }
  getSnapshot(path, id) {
    return structuredClone(this.borrowSnapshot(path, id));
  }
  // Resolve the active pass inside the workspace queue.
  async actionForComparison(target, action, input) {
    const path = target.repo.path;
    const data = await this.load(path);
    if (data.repository.id !== target.repositoryId)
      fail(409, "REPOSITORY_CHANGED", "The selected repository changed.");
    const pass = activePass(data.comparisons[target.comparisonId]);
    if (!pass)
      fail(
        409,
        "COMPARISON_CHANGED",
        "The selected review is no longer available.",
      );
    return this.action(this.borrowSnapshot(path, pass.snapshotId), action, input);
  }
  async action(snapshot, action, input = {}) {
    const {
      commentInputSchema,
      commentPatchSchema,
      legacyCommentSchema,
      groupsSchema,
      outcomeSchema,
    } = await import("../shared/contracts.js");
    const current = await this.load(snapshot.repo.path);
    const data = draftRecords(current);
    let c = this.comparison(data, snapshot);
    if (input.repositoryId && input.repositoryId !== data.repository.id)
      fail(409, "REPOSITORY_CHANGED", "The selected repository changed.");
    if (input.comparisonId && input.comparisonId !== c.id)
      fail(
        409,
        "COMPARISON_CHANGED",
        "The comparison changed. Reopen the intended review.",
      );
    if (input.resetId !== undefined && input.resetId !== (data.resetId ?? null))
      fail(
        409,
        "REVIEW_RESET",
        "Review data was deleted. Reopen the review before saving.",
      );
    const mutationKey = input.clientMutationId
      ? `${c.id}:${input.clientMutationId}`
      : null;
    const mutationDigest = mutationKey && digest([action, input]);
    if (
      input.clientMutationId &&
      (typeof input.clientMutationId !== "string" ||
        input.clientMutationId.length > 160)
    )
      fail(
        422,
        "INVALID_MUTATION_ID",
        "Use a mutation ID of at most 160 characters.",
      );
    if (mutationKey && data.mutations[mutationKey]) {
      if (
        data.mutationDigests?.[mutationKey] &&
        data.mutationDigests[mutationKey] !== mutationDigest
      )
        fail(
          409,
          "MUTATION_REUSED",
          "This mutation ID was already used for a different request. Retry with a new ID.",
        );
      const cached = data.mutations[mutationKey];
      if (
        action === "batch.publish" &&
        !c.batches.some((b) => b.id === cached.id && b.status === "published")
      )
        fail(
          409,
          "BATCH_REVOKED",
          "This batch was revoked. Refresh the preview.",
        );
      return structuredClone(cached);
    }
    if (!isReadAction(action)) {
      // Only the selected comparison changes. Its older passes and reports
      // are immutable, and revoking a published batch only changes its status.
      const { passes, reports, batches, ...records } = c;
      c = {
        ...structuredClone(records),
        passes: passes.map((p) =>
          p.id === records.activePassId ? structuredClone(p) : p,
        ),
        reports: [...reports],
        batches: batches.map((batch) => ({ ...batch })),
      };
      data.comparisons[c.id] = c;
    }
    const pass = activePass(c);
    let result;
    switch (action) {
      case "decision": {
        if (input.passId !== pass.id)
          fail(409, "PASS_CHANGED", "The active review pass changed.");
        if (!snapshot.sections.some((s) => s.id === input.sectionId))
          fail(404, "UNKNOWN_SECTION", "Section not found in this pass.");
        const old = pass.decisions[input.sectionId];
        revision(old, input.expectedRevision);
        if (!["pending", "reviewed", "deferred"].includes(input.status))
          fail(422, "INVALID_STATUS", "Choose a review status.");
        result = pass.decisions[input.sectionId] = {
          status: input.status,
          note: String(input.note || "").slice(0, 2000),
          revision: (old?.revision || 0) + 1,
          updatedAt: now(),
        };
        break;
      }
      case "checks": {
        if (input.passId !== pass.id)
          fail(409, "PASS_CHANGED", "The active pass changed.");
        revision(
          { revision: pass.checksRevision || 0 },
          input.expectedRevision,
        );
        if (
          !input.checks ||
          typeof input.checks !== "object" ||
          Array.isArray(input.checks) ||
          Object.entries(input.checks).some(
            ([id, values]) =>
              !snapshot.sections.some((s) => s.id === id) ||
              !Array.isArray(values) ||
              values.length > 100 ||
              values.some((n) => !Number.isInteger(n) || n < 0 || n >= 100),
          )
        )
          fail(
            422,
            "INVALID_CHECKS",
            "Checklist entries must belong to this snapshot.",
          );
        pass.checksRevision = (pass.checksRevision || 0) + 1;
        pass.checks = input.checks;
        result = pass.checks;
        break;
      }
      case "pass.restart": {
        const next = newPass(snapshot, pass);
        next.groups = structuredClone(pass.groups);
        c.passes.push(next);
        c.activePassId = next.id;
        result = next;
        break;
      }
      case "comment.create": {
        const value = commentInputSchema.parse(input);
        const existing = c.feedback.comments.find((x) => x.id === value.id);
        if (existing) {
          if (
            Object.entries(value).some(
              ([key, value]) =>
                JSON.stringify(existing[key]) !== JSON.stringify(value),
            )
          )
            fail(
              409,
              "COMMENT_EXISTS",
              "This comment ID already exists. Save the draft as another comment.",
            );
          result = existing;
          break;
        }
        if (
          value.anchor?.path !== undefined &&
          value.anchor.path !== value.path
        )
          fail(
            422,
            "INVALID_ANCHOR",
            "The anchor must refer to the commented file.",
          );
        if (value.anchor) this.validateAnchor(data, value.anchor, c.id);
        result = {
          ...value,
          id: value.id || randomUUID(),
          comparisonId: c.id,
          status: "open",
          revision: 1,
          createdAt: now(),
          updatedAt: now(),
        };
        c.feedback.comments.push(result);
        break;
      }
      case "comment.update":
      case "comment.delete": {
        const comment = c.feedback.comments.find((x) => x.id === input.id);
        if (!comment) fail(404, "NOT_FOUND", "Comment not found.");
        revision(comment, input.expectedRevision);
        if (action === "comment.delete") {
          c.feedback.comments = c.feedback.comments.filter(
            (x) => x.id !== input.id,
          );
          result = { deleted: true };
          break;
        }
        const patch = commentPatchSchema.parse(input.patch);
        if (Object.hasOwn(patch, "anchor"))
          comment.originalAnchor ||= comment.anchor;
        if (patch.anchor) {
          if (patch.anchor.path !== comment.path)
            fail(
              422,
              "INVALID_ANCHOR",
              "The anchor must refer to the commented file.",
            );
          this.validateAnchor(data, patch.anchor, c.id);
          comment.originalAnchor ||= comment.anchor;
        }
        const edited = ["text", "intent", "section", "anchor"].some((k) =>
          Object.hasOwn(patch, k),
        );
        Object.assign(comment, patch, {
          status: edited ? "open" : patch.status || comment.status,
          revision: comment.revision + 1,
          updatedAt: now(),
        });
        if (patch.anchor === null) delete comment.anchor;
        if (patch.section === null) delete comment.section;
        result = comment;
        break;
      }
      case "general": {
        revision(c.feedback, input.expectedRevision);
        const text = String(input.text || "");
        if (text.length > MAX_GENERAL_LENGTH)
          fail(
            413,
            "GENERAL_LIMIT",
            `Shorten general instructions to ${MAX_GENERAL_LENGTH.toLocaleString("en-US")} characters or fewer. Your draft has been kept.`,
          );
        c.feedback.general = text;
        c.feedback.revision++;
        result = c.feedback;
        break;
      }
      case "import": {
        const key =
          String(input.installationId || "legacy") +
          ":" +
          digest(input.feedback || {});
        if (!data.imports[key]) {
          const comments = input.feedback?.comments ?? [];
          let skipped = Array.isArray(comments) ? 0 : 1;
          for (const candidate of Array.isArray(comments) ? comments : []) {
            const parsed = legacyCommentSchema.safeParse(candidate);
            if (!parsed.success) {
              skipped++;
              continue;
            }
            let value = parsed.data;
            const existing = c.feedback.comments.find(
              (x) => x.id === value.id,
            );
            if (
              existing &&
              Object.entries(value).every(
                ([k, v]) => JSON.stringify(existing[k]) === JSON.stringify(v),
              )
            )
              continue;
            if (existing) value = { ...value, id: randomUUID() };
            c.feedback.comments.push({
              ...value,
              id: value.id || randomUUID(),
              comparisonId: c.id,
              status: value.status || "open",
              revision: 1,
              createdAt: now(),
              updatedAt: now(),
            });
          }
          const general = input.feedback?.general ?? "";
          if (typeof general !== "string") skipped++;
          else if (general && general !== c.feedback.general) {
            if (c.feedback.general || c.feedback.revision) skipped++;
            else {
              c.feedback.general = general;
              c.feedback.revision++;
            }
          }
          if (
            input.review?.version === snapshot.version &&
            !Object.keys(pass.decisions).length
          )
            for (const id of input.review.reviewed || [])
              if (snapshot.sections.some((s) => s.id === id))
                pass.decisions[id] = {
                  status: "reviewed",
                  revision: 1,
                  updatedAt: now(),
                };
          if (
            input.review?.version &&
            input.review.version !== snapshot.version
          ) {
            data.legacyReviews = { ...data.legacyReviews, [key]: input.review };
          }
          data.imports = {
            ...data.imports,
            [key]: skipped ? { at: now(), skipped } : now(),
          };
        }
        const skipped = data.imports[key].skipped ?? 0;
        result = { imported: !skipped, skipped };
        break;
      }
      case "batch.publish": {
        const conflict = () =>
          fail(
            409,
            "PREVIEW_CHANGED",
            "Feedback or the active review changed. Refresh the preview and check it before publishing again.",
          );
        if (
          pass?.snapshotId !== snapshot.version ||
          !Array.isArray(input.commentIds) ||
          typeof input.includeGeneral !== "boolean" ||
          !input.previewDigest
        )
          conflict();
        const ids = new Set(input.commentIds);
        const comments = c.feedback.comments.filter(
          (x) => ids.has(x.id) && x.text.trim(),
        );
        if (comments.length !== input.commentIds.length) conflict();
        const general =
          input.includeGeneral && c.feedback.general.trim()
            ? c.feedback.general
            : "";
        const files = feedbackFiles({ comments });
        const markdown = formatPrompt(snapshot, files, general);
        // Rebuild the exact approved selection inside the workspace queue.
        const ordered = files.flatMap((file) => file.comments);
        const expected = await publicationInput(
          snapshot,
          { pass, resetId: data.resetId },
          c.feedback,
          ordered,
          input.includeGeneral,
          markdown,
        );
        if (input.previewDigest !== expected.previewDigest) conflict();
        if (!markdown)
          fail(422, "EMPTY_BATCH", "Select comments or general instructions.");
        result = {
          id: randomUUID(),
          comparisonId: c.id,
          snapshotId: snapshot.version,
          passId: pass.id,
          comments: structuredClone(ordered),
          general,
          markdown,
          status: "published",
          createdAt: now(),
        };
        if (Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024)
          fail(
            413,
            "BATCH_TOO_LARGE",
            "Publish a smaller file selection (maximum 2 MiB per batch).",
          );
        c.batches.push(result);
        break;
      }
      case "batch.list":
        return c.batches.filter((b) => b.status === "published").map(batchSummary);
      case "batch.get": {
        const batch = c.batches.find(
          (b) => b.id === input.id && b.status === "published",
        );
        if (!batch) fail(404, "NOT_FOUND", "Published batch not found.");
        return structuredClone(batch);
      }
      case "batch.revoke": {
        const batch = c.batches.find((b) => b.id === input.id);
        if (!batch) fail(404, "NOT_FOUND", "Batch not found.");
        batch.status = "revoked";
        result = { revoked: true };
        break;
      }
      case "batch.report": {
        const batch = c.batches.find(
          (b) => b.id === input.id && b.status === "published",
        );
        if (!batch) fail(404, "NOT_FOUND", "Published batch not found.");
        const inspected = data.snapshots[input.snapshotId];
        if (!inspected || inspected.comparisonId !== c.id)
          fail(
            409,
            "WRONG_SNAPSHOT",
            "Read a snapshot for this comparison first.",
          );
        if (!Array.isArray(input.outcomes) || input.outcomes.length > 100)
          fail(422, "INVALID_OUTCOMES", "Report at most 100 outcomes.");
        result = [];
        for (const value of input.outcomes) {
          const outcome = outcomeSchema.parse(value),
            captured = batch.comments.find((x) => x.id === outcome.commentId);
          if (!captured)
            fail(422, "UNKNOWN_COMMENT", "Comment is not in this batch.");
          if (
            outcome.sectionIds?.some(
              (id) => !inspected.sections.some((s) => s.id === id),
            )
          )
            fail(
              422,
              "UNKNOWN_SECTION",
              "Report contains an unknown section.",
            );
          const report = {
            ...outcome,
            id: randomUUID(),
            batchId: batch.id,
            commentRevision: captured.revision,
            snapshotId: input.snapshotId,
            createdAt: now(),
          };
          c.reports.push(report);
          result.push(report);
          const comment = c.feedback.comments.find(
            (x) => x.id === captured.id,
          );
          if (
            comment &&
            comment.revision === captured.revision &&
            comment.status !== "resolved" &&
            outcome.outcome === "addressed"
          ) {
            comment.status = "addressed";
            comment.revision++;
            comment.updatedAt = now();
          }
        }
        break;
      }
      case "plan.save": {
        revision({ revision: pass.planRevision }, input.expectedRevision);
        const groups = groupsSchema.parse(input.groups);
        validateGroups(snapshot, groups);
        pass.planHistory.push({
          revision: pass.planRevision,
          groups: pass.groups,
        });
        pass.groups = groups;
        pass.planRevision++;
        pass.needsUpdating = false;
        result = pass;
        break;
      }
      case "plan.propose": {
        const target = this.borrowSnapshot(snapshot.repo.path, input.snapshotId);
        if (target.comparisonId !== c.id)
          fail(
            409,
            "WRONG_COMPARISON",
            "Proposal belongs to another comparison.",
          );
        const groups = groupsSchema.parse(input.groups);
        validateGroups(target, groups);
        const key = digest([input.snapshotId, groups]);
        const existing = c.proposals.find((p) => p.key === key);
        if (existing) {
          result = existing;
          break;
        }
        result = {
          id: randomUUID(),
          key,
          snapshotId: input.snapshotId,
          groups,
          status: "pending",
          createdAt: now(),
          expectedPlanRevision: pass.planRevision,
        };
        if (target.version === snapshot.version && !pass.groups.length) {
          pass.groups = groups;
          pass.planRevision++;
          pass.needsUpdating = false;
          result.status = "accepted";
        }
        c.proposals.push(result);
        break;
      }
      case "plan.accept":
      case "plan.dismiss": {
        const proposal = c.proposals.find(
          (p) => p.id === input.id && p.status === "pending",
        );
        if (!proposal) fail(404, "NOT_FOUND", "Pending proposal not found.");
        if (action === "plan.accept") {
          revision({ revision: pass.planRevision }, input.expectedRevision);
          if (proposal.snapshotId !== snapshot.version)
            fail(
              409,
              "SNAPSHOT_CHANGED",
              "Activate the proposed snapshot before accepting this plan.",
            );
          pass.planHistory.push({
            revision: pass.planRevision,
            groups: pass.groups,
          });
          pass.groups = proposal.groups;
          pass.planRevision++;
          pass.needsUpdating = false;
        }
        proposal.status = action === "plan.accept" ? "accepted" : "dismissed";
        result = proposal;
        break;
      }
      case "pass.changes": {
        const requested = c.passes.find((p) => p.id === input.passId);
        if (!requested) fail(404, "NOT_FOUND", "Review pass not found.");
        const previous = c.passes.find(
          (p) => p.id === requested.previousPassId,
        );
        const currentSnapshot = data.snapshots[requested.snapshotId],
          previousSnapshot = previous && data.snapshots[previous.snapshotId];
        if (currentSnapshot?.evicted || previousSnapshot?.evicted)
          return { matches: {}, removed: [], unavailable: true };
        return structuredClone(
          this.#compare(previousSnapshot, currentSnapshot),
        );
      }
      case "history":
        return {
          passes: structuredClone(c.passes),
          snapshots: Object.values(data.snapshots)
            .filter((s) => s.comparisonId === c.id)
            .map((s) => ({
              version: s.version,
              capturedAt: s.capturedAt,
              evicted: !!s.evicted,
            })),
        };
      case "storage.reset": {
        if (input.confirmRepository !== snapshot.repo.name)
          fail(
            422,
            "CONFIRM_REPOSITORY",
            "Type the repository name to delete its review data.",
          );
        const comparisonIds = Object.keys(data.comparisons);
        data.resetId = randomUUID();
        data.comparisons = {};
        data.legacyReviews = {};
        data.mutations = {};
        data.mutationDigests = {};
        for (const [id, s] of Object.entries(data.snapshots))
          if (id !== snapshot.version) data.snapshots[id] = evictedSnapshot(s);
        const fresh = this.comparison(data, snapshot),
          next = newPass(snapshot);
        fresh.passes = [next];
        fresh.activePassId = next.id;
        fresh.latestSnapshotId = snapshot.version;
        data.activeSnapshotId = snapshot.version;
        result = { reset: true, comparisonIds };
        break;
      }
      case "storage.clear": {
        const referenced = pinnedSnapshots(data, { clearingHistory: true });
        for (const [id, s] of Object.entries(data.snapshots))
          if (!referenced.has(id)) data.snapshots[id] = evictedSnapshot(s);
        result = { cleared: true };
        break;
      }
      default:
        fail(404, "UNKNOWN_ACTION", "Unknown review operation.");
    }
    if (mutationKey) {
      data.mutations = { ...data.mutations, [mutationKey]: structuredClone(result) };
      data.mutationDigests = { ...data.mutationDigests, [mutationKey]: mutationDigest };
      const keys = Object.keys(data.mutations);
      for (const key of keys.slice(0, Math.max(0, keys.length - 2000))) {
        delete data.mutations[key];
        delete data.mutationDigests[key];
      }
    }
    await this.persist(data);
    Object.assign(current, data);
    return structuredClone(result);
  }
  validateAnchor(data, anchor, comparisonId) {
    const s = data.snapshots[anchor.snapshotId];
    if (s && s.comparisonId !== comparisonId)
      fail(422, "INVALID_ANCHOR", "Anchor belongs to another comparison.");
    if (!s || s.evicted)
      fail(410, "HISTORY_EVICTED", "The captured source is unavailable.");
    const f = s.files.find(
      (f) => f.id === anchor.fileId && f.path === anchor.path,
    );
    if (!f) fail(422, "INVALID_ANCHOR", "Choose a file from this snapshot.");
    if (anchor.startLine) {
      const { startLine, endLine, side } = anchor;
      const page = sourceLines(f, side, startLine, endLine - startLine + 1);
      if (!page)
        fail(422, "INVALID_ANCHOR", "Text is unavailable on this side.");
      if (endLine > page.totalLines)
        fail(422, "INVALID_ANCHOR", "The selection is outside the file.");
      anchor.quote = page.rows.join("\n");
      if (Buffer.byteLength(anchor.quote) > 16384)
        fail(413, "ANCHOR_LIMIT", "Select no more than 16 KiB of text.");
    }
  }
}

export function validateGroups(snapshot, groups) {
  const valid = new Set(snapshot.sections.map((section) => section.id));
  const ids = new Set();
  for (const g of groups) {
    if (ids.has(g.id))
      fail(422, "DUPLICATE_GROUP", "Group IDs must be unique.");
    ids.add(g.id);
    const sections = new Set(g.sections);
    if (
      sections.size !== g.sections.length ||
      g.sections.some((id) => !valid.has(id))
    )
      fail(
        422,
        "UNKNOWN_SECTION",
        "Groups must contain unique, existing sections.",
      );
    if (Object.keys(g.explanations).some((id) => !sections.has(id)))
      fail(
        422,
        "INVALID_EXPLANATION",
        "Explanations must reference group sections.",
      );
  }
}
