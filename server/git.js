import { runGit as git } from "./processes.js";
import { realpath, lstat, mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { batches, describeFile, originalRevisions, workingFile } from "./files.js";
import { expandHomePath } from "./directories.js";

const maxChangedFiles = 500;
const maxTextBytes = 2 * 1024 * 1024;
// Leave room for Git's headers and diff markers in the 16 MiB output buffer.
const batchBytes = 6 * 1024 * 1024;
const textSize = (revision) => revision?.size <= maxTextBytes ? revision.size : 0;
const hasLink = ({ before, after }) => before?.mode === "120000" || after?.mode === "120000";
const diffArgs = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
const statusArgs = [
  "status",
  "--porcelain=v2",
  "--no-renames",
  "-z",
  "--untracked-files=all",
];

// mW includes staged modes on core.fileMode=false filesystems. Disabling
// renames gives one NUL-delimited record per path, including embedded spaces
// and newlines. Unmerged entries have an extra mode and blob ID.
function* workingEntries(inventory, limit) {
  for (const row of inventory.split("\0", limit)) {
    if (row.startsWith("? ")) {
      yield { path: row.slice(2) };
      continue;
    }
    const match = row.startsWith("u ")
      ? /^u \S+ \S+ \d+ \d+ \d+ (\d+) \S+ \S+ \S+ (.*)$/s.exec(row)
      : /^1 \S+ \S+ \d+ \d+ (\d+) \S+ \S+ (.*)$/s.exec(row);
    if (match) yield { path: match[2], mode: match[1] };
  }
}

/** @param {string} value Serialize structured inputs before hashing. */
export const hash = (value) =>
  createHash("sha256").update(value).digest("hex").slice(0, 24);

function category(path) {
  if (/(^|\/)(test[s]?|__tests__)(\/|$)|\.(test|spec)\./i.test(path))
    return ["Tests", /tsx|jsx/.test(path) ? "TSX" : "TypeScript"];
  if (/\.(md|mdx|rst|txt)$/i.test(path)) return ["Docs", "Markdown"];
  if (/(^|\/)server\//.test(path)) return ["Backend", "JavaScript"];
  if (/(^|\/)pipeline\//.test(path)) return ["Pipeline", "JavaScript"];
  if (/\.(jsx|tsx|html|css)$|src\/main\./.test(path))
    return [
      "UI",
      /tsx|jsx/.test(path)
        ? "TSX"
        : path.endsWith(".css")
          ? "CSS"
          : "JavaScript",
    ];
  if (/\.(json|ya?ml|toml)$|(^|\/)\./.test(path))
    return ["Config", "Configuration"];
  return ["Code", "Code"];
}
function section(path, header, lines, extra = {}) {
  const [role, language] = category(path);
  return {
    id: `hunk-${hash(JSON.stringify([path, header, lines]))}`,
    path,
    role,
    language,
    group: null,
    symbol: header,
    title: header.startsWith("@@")
      ? header.replace(/^@@.*?@@\s*/, "") || "Changed section"
      : header,
    explanation: "",
    checklist: [],
    lines,
    ...extra,
  };
}
function parsePatch(path, patch) {
  const result = [];
  let current, oldLine, newLine;
  for (const row of patch.split("\n")) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (row.startsWith("diff --git ")) {
      // A type change can be a delete and an add in one Git response.
      current = null;
    } else if (match) {
      oldLine = Number(match[1]);
      newLine = Number(match[2]);
      current = { header: row, lines: [] };
      result.push(current);
    } else if (current?.lines.length && row.startsWith("\\ ")) {
      // Git localizes this marker. It qualifies the preceding source line
      // (both sides on context) and never consumes a line number.
      current.lines.at(-1).noNewline = true;
    } else if (current && [" ", "-", "+"].includes(row[0])) {
      const type =
        row[0] === "+" ? "add" : row[0] === "-" ? "remove" : "context";
      current.lines.push({
        type,
        text: row.slice(1),
        old: type === "add" ? null : oldLine++,
        new: type === "remove" ? null : newLine++,
        extra: false,
      });
    }
  }
  // Git writes two patches for a type change. A byte-for-byte comparison
  // produces no replacement hunk when only the type differs.
  if (
    result.length === 2 &&
    /^deleted file mode /m.test(patch) &&
    /^new file mode /m.test(patch)
  )
    return [
      section(
        path,
        "File type changed",
        result.flatMap((item) => item.lines),
      ),
    ];
  if (result.length)
    return result.map((item) => section(path, item.header, item.lines));
  if (patch.trim()) {
    const binary = /Binary files|GIT binary patch/.test(patch);
    const detail = binary
      ? "Binary file changed."
      : patch
          .split("\n")
          .filter((row) => /mode |rename |similarity /.test(row))
          .join("\n") || "File metadata changed.";
    return [
      section(
        path,
        binary ? "Binary file changed" : "File metadata changed",
        detail
          .split("\n")
          .map((text) => ({ type: "context", text, old: null, new: null })),
        { binary },
      ),
    ];
  }
  return [];
}
function addedFile(path, { revision, bytes }) {
  const binary = bytes?.subarray(0, 8192).includes(0);
  if (binary || revision.size > maxTextBytes)
    return [
      section(
        path,
        binary ? "New binary file" : "Large file",
        [
          {
            type: "context",
            text: `${binary ? "Binary file" : "Text preview omitted: larger than 2 MiB"} (${revision.size.toLocaleString()} bytes).`,
            old: null,
            new: null,
          },
        ],
        { binary: true },
      ),
    ];
  const rows = bytes.toString("utf8").split("\n");
  const noNewline = rows.at(-1) !== "";
  if (!noNewline) rows.pop();
  const lines = rows.map((text, index) => ({
    type: "add",
    text,
    old: null,
    new: index + 1,
    extra: false,
  }));
  if (noNewline) lines.at(-1).noNewline = true;
  return [
    section(
      path,
      `New file · ${lines.length} ${lines.length === 1 ? "line" : "lines"}`,
      lines.length
        ? lines
        : [
            {
              type: "context",
              text: "Empty file added.",
              old: null,
              new: null,
            },
          ],
    ),
  ];
}
async function readBlobs(root, files, remaining) {
  const revisions = files.flatMap((file) => [file.before, file.after])
    .filter((revision) => revision?.size <= Math.min(remaining, maxTextBytes));
  const blobs = new Map();
  if (!revisions.length) return blobs;
  const output = await git(root, ["cat-file", "--batch"], {
    input: revisions.map(({ hash }) => hash + "\n").join(""),
    encoding: "buffer",
  });
  // Git frames each blob with an ASCII header and a trailing LF. Contents
  // can include arbitrary bytes, so consume precisely the advertised size.
  let offset = 0;
  for (const { hash, size } of revisions) {
    const start = output.indexOf(10, offset) + 1;
    const end = start + size;
    if (output.toString("ascii", offset, start) !== `${hash} blob ${size}\n` || output[end] !== 10)
      throw new Error("Git returned an incomplete blob.");
    blobs.set(hash, output.subarray(start, end));
    offset = end + 1;
  }
  return blobs;
}

// Diff exactly the bytes used for context and anchors. Prefix basenames
// with their index to avoid collisions while keeping extension-based drivers.
async function diffCaptured(files, hunks) {
  const names = files.map((file, i) => {
    const name = `${i}-${basename(file.path)}`;
    return Buffer.byteLength(name) <= 255 ? name : `${i}-`;
  });
  const dir = await mkdtemp(join(tmpdir(), "ordiff-snapshot-"));
  try {
    for (const side of ["before", "after"]) {
      await mkdir(join(dir, side));
      let index = 0;
      for (const group of batches(files, () => 1, 16)) {
        await Promise.all(group.map((file) =>
          writeFile(join(dir, side, names[index++]), file[`${side}Text`] ?? "")));
      }
    }
    const patch = await git(dir, [
      ...diffArgs, "--no-index", "--no-prefix", "--unified=3", "--", "before", "after",
    ]).catch((error) => {
      if (error.code !== 1) throw error;
      return error.stdout;
    });
    for (const part of patch.split(/(?:^|\n)diff --git /).slice(1)) {
      const match = /^"?before\/(\d+)-/.exec(part);
      if (!match) throw new Error("Unexpected Git patch header.");
      const { path } = files[Number(match[1])];
      hunks.set(path, parsePatch(path, part));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function repositoryRoot(input) {
  if (typeof input !== "string" || !input.trim())
    throw new Error("Enter a local Git repository directory.");
  let root;
  try {
    const directory = await realpath(expandHomePath(input));
    root = (await git(directory, ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    throw new Error(
      "This directory is not an accessible Git repository. Check the path and try again.",
    );
  }
  return root;
}
async function readRepositoryOnce(
  input,
  comparison = { kind: "working-tree" },
) {
  const { comparisonSchema } = await import("../shared/contracts.js");
  comparison = comparisonSchema.parse(comparison);
  const root = await repositoryRoot(input);
  const [head, name] = await Promise.all([
    git(root, ["rev-parse", "--verify", "HEAD"]).catch(() => ""),
    git(root, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => ""),
  ]).then((values) => values.map((value) => value.trim()));
  const branch = name || (head ? `Detached ${head.slice(0, 7)}` : "New branch");
  let before = head,
    after = null;
  if (comparison.kind !== "working-tree") {
    const resolveRef = async (ref) => {
      try {
        return (
          await git(root, [
            "rev-parse",
            "--verify",
            "--end-of-options",
            `${ref}^{commit}`,
          ])
        ).trim();
      } catch {
        throw Object.assign(
          new Error("Choose a valid local commit or branch."),
          { status: 422 },
        );
      }
    };
    [before, after] = await Promise.all([
      resolveRef(comparison.kind === "branch" ? comparison.baseRef : comparison.beforeRef),
      resolveRef(comparison.kind === "branch" ? comparison.headRef : comparison.afterRef),
    ]);
    if (comparison.kind === "branch") {
      const bases = (
        await git(root, ["merge-base", "--all", before, after]).catch(() => "")
      )
        .trim()
        .split("\n")
        .filter(Boolean);
      if (bases.length !== 1)
        throw Object.assign(
          new Error(
            bases.length
              ? "Multiple merge bases. Choose exact commits."
              : "No merge base found.",
          ),
          { status: 422 },
        );
      before = bases[0];
    }
  }
  const inventory = after ? "" : await git(root, statusArgs);
  const gitModes = new Map(), untracked = new Set();
  for (const { path, mode } of workingEntries(inventory)) {
    if (!mode) untracked.add(path);
    else if (["100644", "100755", "120000"].includes(mode)) gitModes.set(path, mode);
  }
  async function capture(file) {
    if (after) return [file, null];
    const { path } = file;
    try {
      const working = await workingFile(root, path, { captureLink: true, gitMode: gitModes.get(path) });
      return [file, working];
    } catch (error) {
      if (![403, 404].includes(error.status)) throw error;
      return [file, null];
    }
  }
  // Bound concurrent working reads (up to 25 MiB each). Consume them in
  // path order so the same files always win the shared source budget.
  async function* captures(files) {
    for (const group of batches(files, () => 1, 4))
      yield* await Promise.all(group.map(capture));
  }
  const refs = after ? [before, after] : [before];
  const tracked = (await git(root, before
    ? [...diffArgs, "--name-only", "-z", ...refs, "--"]
    : ["ls-files", "-z"])).split("\0").filter(Boolean);
  const paths = [...new Set([...tracked, ...untracked])].sort();
  if (paths.length > maxChangedFiles)
    throw new Error(
      `This working tree has more than ${maxChangedFiles} changed files. Narrow the changes before opening it in Ordiff.`,
    );
  // Defer content inspection until after the file limit. Respect Git's
  // binary classification (including .gitattributes) even for valid UTF-8.
  const [originals, updates, stats] = await Promise.all([
    originalRevisions(root, paths, before),
    originalRevisions(root, paths, after),
    before && tracked.length ? git(root, [...diffArgs, "--numstat", "-z", ...refs, "--"]) : "",
  ]);
  const binary = new Set(stats.split("\0").filter((row) => row.startsWith("-\t-\t")).map((row) => row.slice(4)));
  const files = paths.map((path) => ({
    id: `file-${hash(path)}`, path,
    before: originals.get(path) ?? null,
    after: updates.get(path) ?? null,
    beforeText: null, afterText: null,
  }));
  const hunks = new Map(), changed = [];
  let remaining = 64 * 1024 * 1024;
  const blobBytes = (file) => textSize(file.before) + textSize(file.after);
  for (const batch of batches(files, blobBytes, batchBytes)) {
    const blobs = await readBlobs(root, batch, remaining);
    for await (const [file, working] of captures(batch)) {
      const { path } = file;
      if (working) file.after = working.revision;
      for (const side of ["before", "after"]) {
        const revision = file[side];
        if (!revision || revision.size > remaining) continue;
        const bytes = side === "after" && working ? working.bytes : blobs.get(revision.hash);
        if (bytes && bytes.length <= maxTextBytes && !bytes.includes(0)) {
          file[`${side}Text`] = bytes.toString("utf8");
          remaining -= bytes.length;
        }
      }
      const complete = (!file.before || file.beforeText !== null) &&
        (!file.after || file.afterText !== null);
      const compare = complete && (file.beforeText ?? "") !== (file.afterText ?? "");
      const isNew = !before || untracked.has(path);
      if (isNew && !working) continue;
      // A binary numstat for a type change can hide the regular file's side
      // of a link swap. Compare both sides whenever we captured both as text.
      if (compare && (isNew || !binary.has(path) || hasLink(file))) {
        changed.push(file);
      } else if (isNew) {
        hunks.set(path, addedFile(path, working));
      } else {
        // Binary, mode-only and uncaptured revisions still need Git metadata.
        const patch = await git(root, [...diffArgs, "--unified=3", ...refs, "--", `:(literal)${path}`]);
        hunks.set(path, parsePatch(path, patch));
      }
    }
  }
  const patchBytes = (file) => Buffer.byteLength(file.beforeText ?? "") + Buffer.byteLength(file.afterText ?? "");
  for (const batch of batches(changed, patchBytes, batchBytes)) await diffCaptured(batch, hunks);
  const sections = [];
  // The temporary text files have no Git permissions or type information.
  // Bind those to each hunk after rebuilding it from the captured bytes.
  for (const file of files) {
    const modes = {
      before: file.before?.mode ?? null,
      after: file.after?.mode ?? null,
    };
    const preview = describeFile(file, before, after);
    const link = hasLink(file);
    for (const item of hunks.get(file.path) ?? []) {
      sections.push(item);
      item.fileId = file.id;
      if (preview && (item.binary || preview.kind !== "unsupported"))
        item.file = preview;
      // A link replacing a binary (or vice versa) has only one text side.
      if (item.binary || link)
        item.id = `hunk-${hash(JSON.stringify([item.id, file.before?.hash, file.after?.hash]))}`;
      if (
        [modes.before, modes.after].some((mode) => mode && mode !== "100644")
      ) {
        item.modes = modes;
        item.id = `hunk-${hash(JSON.stringify([item.id, modes]))}`;
      }
    }
  }
  if (!after) {
    const moved = () => Object.assign(
      new Error("Files are still changing. Refresh again."),
      { status: 409, code: "SNAPSHOT_MOVED" },
    );
    const [endInventory, endHead] = await Promise.all([
      git(root, statusArgs),
      git(root, ["rev-parse", "--verify", "HEAD"]).catch(() => ""),
    ]);
    if (inventory !== endInventory || head !== endHead.trim()) throw moved();
    for await (const [file, current] of captures(files.filter((file) => file.after))) {
      if (current?.revision.hash !== file.after.hash || current.revision.mode !== file.after.mode)
        throw moved();
    }
  }
  const version = hash(
    JSON.stringify(
      [
        root,
        comparison,
        before,
        after,
        sections.map((item) => [item.id, item.file]),
        files.map((f) => [f.path, f.before, f.after]),
      ],
      (key, value) =>
        // Regular, non-executable files keep the v0.4 snapshot identity.
        key === "mode" && value === "100644" ? undefined : value,
    ),
  );
  return {
    version,
    snapshotId: version,
    comparison,
    resolved: { before, after },
    capturedAt: new Date().toISOString(),
    files,
    repo: {
      path: root,
      name: basename(root),
      branch,
      hasHead: Boolean(head),
      source: "git",
    },
    sections,
    groups: [],
    planStatus: "none",
  };
}

export async function listRefs(root) {
  const rows = await git(root, [
    "for-each-ref",
    "--format=%(refname:short)%09%(objectname)%09%(subject)",
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]);
  return rows
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((row) => {
      const [name, oid, ...subject] = row.split("\t");
      return { name, oid, subject: subject.join("\t") };
    });
}
export async function listCommits(root, ref = "HEAD", offset = 0, limit = 100) {
  const oid = (
    await git(root, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${ref}^{commit}`,
    ])
  ).trim();
  return (
    await git(root, [
      "log",
      `--skip=${offset}`,
      `--max-count=${limit}`,
      "--format=%H%x09%s",
      oid,
      "--",
    ])
  )
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((row) => {
      const [oid, ...subject] = row.split("\t");
      return { oid, subject: subject.join("\t") };
    });
}

export async function readRepository(
  input,
  comparison = { kind: "working-tree" },
) {
  try {
    return await readRepositoryOnce(input, comparison);
  } catch (error) {
    if (error.code !== "SNAPSHOT_MOVED") throw error;
    return readRepositoryOnce(input, comparison);
  }
}
export async function sourceSignature(snapshot) {
  const root = snapshot.repo.path,
    spec = snapshot.comparison;
  if (
    spec?.kind === "commits" &&
    /^[a-f0-9]{40,64}$/.test(spec.beforeRef) &&
    /^[a-f0-9]{40,64}$/.test(spec.afterRef)
  )
    return snapshot.version;
  if (spec && spec.kind !== "working-tree") {
    const refs =
      spec.kind === "branch"
        ? [spec.baseRef, spec.headRef]
        : [spec.beforeRef, spec.afterRef];
    const tips = await Promise.all(
      refs.map((ref) =>
        git(root, [
          "rev-parse",
          "--verify",
          "--end-of-options",
          `${ref}^{commit}`,
        ]),
      ),
    );
    return hash(JSON.stringify([root, spec, tips]));
  }
  // Include live paths even before the user activates a pending update.
  // Porcelain v2 also detects a staged chmod without any filesystem write.
  const status = await git(root, statusArgs);
  const head = await git(root, ["rev-parse", "--verify", "HEAD"]).catch(
    () => "",
  );
  const stats = [];
  for (const { path } of workingEntries(status, maxChangedFiles)) {
    try {
      const stat = await lstat(join(root, path));
      stats.push([stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs]);
    } catch {
      stats.push(null);
    }
  }
  return hash(JSON.stringify([root, status, head, stats]));
}
