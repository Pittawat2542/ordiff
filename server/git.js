import { runFile } from "./processes.js";
import { realpath, lstat, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { describeFile, originalRevision, workingFile } from "./files.js";
import { expandHomePath } from "./directories.js";

const exec = runFile;
const maxChangedFiles = 500;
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
async function git(path, args) {
  return (
    await exec(
      "git",
      ["--no-pager", "-c", "core.quotePath=false", "-C", path, ...args],
      {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        timeout: 15000,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
    )
  ).stdout;
}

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
  if (binary || revision.size > 2 * 1024 * 1024)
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
  let head = "";
  try {
    head = (await git(root, ["rev-parse", "--verify", "HEAD"])).trim();
  } catch {
    /* New repositories have no HEAD. */
  }
  const branch =
    (
      await git(root, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")
    ).trim() || (head ? `Detached ${head.slice(0, 7)}` : "New branch");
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
    before = await resolveRef(
      comparison.kind === "branch" ? comparison.baseRef : comparison.beforeRef,
    );
    after = await resolveRef(
      comparison.kind === "branch" ? comparison.headRef : comparison.afterRef,
    );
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
  const inventory = !after ? await git(root, statusArgs) : "";
  const gitModes = new Map();
  for (const { path, mode } of workingEntries(inventory))
    if (["100644", "100755", "120000"].includes(mode)) gitModes.set(path, mode);
  const captureWorking = (path) =>
    workingFile(root, path, { captureLink: true, gitMode: gitModes.get(path) });
  const untracked = after
    ? []
    : (await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]))
        .split("\0")
        .filter(Boolean);
  const tracked = (
    await git(
      root,
      after
        ? ["diff", "--name-only", "--no-renames", "-z", before, after, "--"]
        : head
          ? ["diff", "--name-only", "--no-renames", "-z", "HEAD", "--"]
          : ["ls-files", "-z"],
    )
  )
    .split("\0")
    .filter(Boolean);
  const paths = [...new Set([...tracked, ...untracked])].sort();
  if (paths.length > maxChangedFiles)
    throw new Error(
      `This working tree has more than ${maxChangedFiles} changed files. Narrow the changes before opening it in Ordiff.`,
    );
  const sections = [],
    files = [];
  let capturedBytes = 0;
  for (const path of paths) {
    const original = await originalRevision(root, path, before);
    let working = null;
    if (!after) {
      try {
        working = await captureWorking(path);
      } catch (error) {
        if (![403, 404].includes(error.status)) throw error;
      }
    }
    if ((!head && !after) || untracked.includes(path)) {
      if (working) sections.push(...addedFile(path, working));
    } else
      sections.push(
        ...parsePatch(
          path,
          await git(root, [
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--unified=3",
            before,
            ...(after ? [after] : []),
            "--",
            `:(literal)${path}`,
          ]),
        ),
      );
    const file = {
      id: `file-${hash(path)}`,
      path,
      before: original,
      after: after
        ? await originalRevision(root, path, after)
        : (working?.revision ?? null),
      beforeText: null,
      afterText: null,
    };
    for (const side of ["before", "after"]) {
      const revision = file[side];
      if (
        !revision ||
        revision.size > 2 * 1024 * 1024 ||
        capturedBytes + revision.size > 64 * 1024 * 1024
      )
        continue;
      let bytes;
      if (side === "before" || after)
        bytes = (
          await exec("git", ["-C", root, "cat-file", "blob", revision.hash], {
            encoding: "buffer",
            maxBuffer: 3 * 1024 * 1024,
            env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
          })
        ).stdout;
      else bytes = working.bytes;
      if (bytes && !bytes.includes(0)) {
        file[`${side}Text`] = bytes.toString("utf8");
        capturedBytes += bytes.length;
      }
    }
    files.push(file);
  }
  // Build text hunks from exactly the bytes used by context and line anchors.
  const temporary = await mkdtemp(join(tmpdir(), "ordiff-snapshot-"));
  try {
    for (const file of files) {
      const relevant = sections.filter((s) => s.path === file.path);
      if (
        relevant.some((s) => s.binary) ||
        (!file.beforeText && !file.afterText)
      )
        continue;
      if (
        (file.before && file.beforeText === null) ||
        (file.after && file.afterText === null)
      )
        continue;
      const beforeFile = join(temporary, `before-${basename(file.path)}`),
        afterFile = join(temporary, `after-${basename(file.path)}`);
      await writeFile(beforeFile, file.beforeText || "");
      await writeFile(afterFile, file.afterText || "");
      let patch;
      try {
        patch = (
          await exec(
            "git",
            [
              "--no-pager",
              "diff",
              "--no-index",
              "--no-color",
              "--no-ext-diff",
              "--no-textconv",
              "--unified=3",
              "--",
              beforeFile,
              afterFile,
            ],
            {
              encoding: "utf8",
              maxBuffer: 16 * 1024 * 1024,
              timeout: 15000,
              env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
            },
          )
        ).stdout;
      } catch (error) {
        if (error.code !== 1) throw error;
        patch = error.stdout;
      }
      if (!patch.trim()) continue;
      const replacements = parsePatch(file.path, patch);
      const start = sections.findIndex((s) => s.path === file.path);
      if (start >= 0) sections.splice(start, relevant.length, ...replacements);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  // The temporary text files have no Git permissions or type information.
  // Bind those to each hunk after rebuilding it from the captured bytes.
  for (const file of files) {
    const modes = {
      before: file.before?.mode ?? null,
      after: file.after?.mode ?? null,
    };
    const preview = describeFile(file, before, after);
    const link = modes.before === "120000" || modes.after === "120000";
    for (const item of sections.filter((s) => s.path === file.path)) {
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
    const endInventory = await git(root, statusArgs);
    const endHead = (
      await git(root, ["rev-parse", "--verify", "HEAD"]).catch(() => "")
    ).trim();
    if (inventory !== endInventory || head !== endHead)
      throw Object.assign(
        new Error("Files are still changing. Refresh again."),
        { status: 409, code: "SNAPSHOT_MOVED" },
      );
    for (const file of files) {
      if (!file.after) continue;
      let current;
      try {
        current = await captureWorking(file.path);
      } catch (error) {
        if ([403, 404].includes(error.status))
          throw Object.assign(
            new Error("Files are still changing. Refresh again."),
            { status: 409, code: "SNAPSHOT_MOVED" },
          );
        throw error;
      }
      if (
        current.revision.hash !== file.after.hash ||
        current.revision.mode !== file.after.mode
      )
        throw Object.assign(
          new Error("Files are still changing. Refresh again."),
          { status: 409, code: "SNAPSHOT_MOVED" },
        );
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
