import { constants } from "node:fs";
import { lstat, open, readlink } from "node:fs/promises";
import {
  resolve,
  relative,
  isAbsolute,
  extname,
  basename,
  dirname,
} from "node:path";
import { runGit } from "./processes.js";
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const blobOptions = { encoding: "buffer", maxBuffer: MAX_FILE_BYTES + 1024 };
const digest = (value) =>
  createHash("sha256").update(value).digest("hex").slice(0, 24);
export class FileError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const formats = {
  png: ["image", "image/png"],
  jpg: ["image", "image/jpeg"],
  jpeg: ["image", "image/jpeg"],
  gif: ["image", "image/gif"],
  webp: ["image", "image/webp"],
  avif: ["image", "image/avif"],
  svg: ["image", "image/svg+xml"],
  ico: ["image", "image/x-icon"],
  bmp: ["image", "image/bmp"],
  tif: ["image", "image/tiff"],
  tiff: ["image", "image/tiff"],
  pdf: ["pdf", "application/pdf"],
  docx: [
    "word",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  doc: ["word-doc", "application/msword"],
  xlsx: [
    "spreadsheet",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ],
  csv: ["csv", "text/csv"],
  md: ["markdown", "text/markdown"],
  markdown: ["markdown", "text/markdown"],
  mp3: ["audio", "audio/mpeg"],
  wav: ["audio", "audio/wav"],
  ogg: ["audio", "audio/ogg"],
  flac: ["audio", "audio/flac"],
  m4a: ["audio", "audio/mp4"],
  mp4: ["video", "video/mp4"],
  webm: ["video", "video/webm"],
  mov: ["video", "video/quicktime"],
};
export function fileFormat(path) {
  const [kind, mimeType] = formats[extname(path).slice(1).toLowerCase()] || [
    "unsupported",
    "application/octet-stream",
  ];
  return { kind, mimeType };
}
async function checkedPath(root, path, captureLink = false) {
  const filename = resolve(root, path);
  const within = relative(root, filename);
  if (
    !within ||
    isAbsolute(path) ||
    within.startsWith("../") ||
    isAbsolute(within)
  )
    throw new FileError(403, "This file is outside the selected repository.");
  let current = root,
    stat;
  for (const part of within.split("/")) {
    current = resolve(current, part);
    try {
      stat = await lstat(current);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR")
        throw new FileError(
          404,
          "This file is no longer in the working tree. Refresh the diff.",
        );
      throw error;
    }
    if (stat.isSymbolicLink() && !(captureLink && current === filename))
      throw new FileError(
        403,
        "Symbolic link targets are not available for preview.",
      );
  }
  return { filename, stat };
}
export async function workingFile(
  root,
  path,
  { captureLink = false, gitMode } = {},
) {
  const { filename, stat: entry } = await checkedPath(root, path, captureLink);
  // Only snapshot capture can request the final link's own bytes. Preview
  // readers reject links at every component, including the leaf.
  if (entry.isSymbolicLink()) {
    const bytes = await readlink(filename, { encoding: "buffer" });
    return {
      bytes,
      revision: { size: bytes.length, hash: digest(bytes), mode: "120000" },
    };
  }
  if (!entry.isFile())
    throw new FileError(404, "This change is not a regular file.");
  let handle;
  try {
    handle = await open(
      filename,
      constants.O_RDONLY | (constants.O_NOFOLLOW || 0),
    );
  } catch (error) {
    if (error.code === "ELOOP")
      throw new FileError(
        403,
        "Symbolic link targets are not available for preview.",
      );
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile())
      throw new FileError(404, "This change is not a regular file.");
    const bytes = stat.size <= MAX_FILE_BYTES ? await handle.readFile() : null;
    const after = await handle.stat();
    const { stat: current } = await checkedPath(root, path);
    if (
      stat.ino !== current.ino ||
      stat.dev !== current.dev ||
      stat.size !== after.size ||
      stat.mode !== after.mode ||
      stat.mtimeMs !== after.mtimeMs
    )
      throw new FileError(
        409,
        "This file changed. Refresh the diff before previewing it.",
      );
    return {
      bytes,
      revision: {
        size: stat.size,
        hash: digest(bytes || `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`),
        mode: gitMode || (stat.mode & 0o100 ? "100755" : "100644"),
      },
    };
  } finally {
    await handle.close();
  }
}
export function* batches(items, size, limit) {
  let start = 0, total = 0;
  for (const [i, item] of items.entries()) {
    const bytes = size(item);
    if (i > start && total + bytes > limit) {
      yield items.slice(start, i);
      start = i;
      total = 0;
    }
    total += bytes;
  }
  if (start < items.length) yield items.slice(start);
}
export async function originalRevisions(root, paths, head) {
  const revisions = new Map();
  if (!head) return revisions;
  // Keep the command line well below ARG_MAX even with long, nested paths.
  const args = paths.map((path) => `:(literal)${path}`);
  for (const group of batches(args, (arg) => Buffer.byteLength(arg) + 1, 64 * 1024)) {
    const tree = await runGit(root, ["ls-tree", "-l", "-z", head, "--", ...group]);
    for (const row of tree.split("\0")) {
      const match = /^(100644|100755|120000) blob ([a-f0-9]+)\s+(\d+)\t(.*)$/s.exec(row);
      if (!match) continue;
      const [, mode, hash, size, path] = match;
      revisions.set(path, { size: Number(size), hash, mode });
    }
  }
  return revisions;
}
export async function originalRevision(root, path, head) {
  return (await originalRevisions(root, [path], head)).get(path) ?? null;
}
export function describeFile({ path, before, after }, head, afterCommit) {
  if (before?.mode === "120000" || after?.mode === "120000") return null;
  return before || after
    ? { ...fileFormat(path), base: head || null, afterCommit, before, after }
    : null;
}
export async function readPreviewFile(snapshot, sectionId, version, side) {
  if (!snapshot || snapshot.version !== version)
    throw new FileError(
      409,
      "The diff changed. Refresh it before opening this preview.",
    );
  const section = snapshot.sections.find((item) => item.id === sectionId);
  if (!section?.file)
    throw new FileError(404, "This changed file is not available for preview.");
  if (!["before", "after"].includes(side))
    throw new FileError(400, "Choose the original file or working tree.");
  const revision = section.file[side];
  if (!revision)
    throw new FileError(
      404,
      side === "before"
        ? "This is a new file with no original version."
        : "This file was deleted from the working tree.",
    );
  if (revision.size > MAX_FILE_BYTES)
    throw new FileError(
      413,
      "File previews are limited to 25 MiB. Open this file in your editor.",
    );
  let bytes;
  const captured = snapshot.files?.find((file) => file.id === section.fileId)?.[
    `${side}Text`
  ];
  if (typeof captured === "string") bytes = Buffer.from(captured);
  else if (side === "before" || section.file.afterCommit)
    bytes = await runGit(snapshot.repo.path, ["cat-file", "blob", revision.hash], blobOptions);
  else {
    const current = await workingFile(snapshot.repo.path, section.path);
    if (!current.bytes || current.revision.hash !== revision.hash)
      throw new FileError(
        409,
        "This file changed. Refresh the diff before previewing it.",
      );
    bytes = current.bytes;
  }
  return { bytes, name: basename(section.path), ...section.file };
}
export async function readMarkdownImage(
  snapshot,
  sectionId,
  version,
  side,
  resource,
) {
  const source = await readPreviewFile(snapshot, sectionId, version, side);
  if (source.kind !== "markdown")
    throw new FileError(
      403,
      "Only Markdown images can be opened through this reference.",
    );
  const section = snapshot.sections.find((item) => item.id === sectionId);
  const local = (value) => {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) return null;
    try {
      return decodeURIComponent(value.split(/[?#]/)[0]);
    } catch {
      return null;
    }
  };
  const { fromMarkdown } = await import("mdast-util-from-markdown");
  const tree = fromMarkdown(source.bytes.toString("utf8"));
  const definitions = new Map(),
    references = new Set();
  function walk(node, visit) {
    visit(node);
    node.children?.forEach((child) => walk(child, visit));
  }
  walk(tree, (node) => {
    if (node.type === "definition") definitions.set(node.identifier, node.url);
  });
  walk(tree, (node) => {
    const url =
      node.type === "image"
        ? node.url
        : node.type === "imageReference"
          ? definitions.get(node.identifier)
          : null;
    if (url && local(url)) references.add(local(url));
  });
  const requested = local(resource);
  if (!requested || !references.has(requested))
    throw new FileError(
      403,
      "This image is not referenced by the Markdown document.",
    );
  const path = relative(
    snapshot.repo.path,
    resolve(
      snapshot.repo.path,
      requested.startsWith("/")
        ? requested.slice(1)
        : `${dirname(section.path)}/${requested}`,
    ),
  );
  if (!path || path.startsWith("../") || isAbsolute(path))
    throw new FileError(403, "This image is outside the selected repository.");
  const format = fileFormat(path);
  if (format.kind !== "image")
    throw new FileError(403, "Only image references can be previewed.");
  if (side === "after") {
    const changed = snapshot.sections.find(
      (item) => item.path === path && item.file,
    );
    if (changed) return readPreviewFile(snapshot, changed.id, version, side);
  }
  const original = await originalRevision(
    snapshot.repo.path,
    path,
    side === "after" && source.afterCommit ? source.afterCommit : source.base,
  );
  if (!original || original.mode === "120000")
    throw new FileError(
      404,
      "This image is not part of the repository snapshot. Refresh the diff.",
    );
  if (original.size > MAX_FILE_BYTES)
    throw new FileError(413, "This image is too large to preview.");
  let bytes;
  if (side === "before" || source.afterCommit)
    bytes = await runGit(snapshot.repo.path, ["cat-file", "blob", original.hash], blobOptions);
  else {
    const current = await workingFile(snapshot.repo.path, path);
    bytes = current.bytes;
    if (!bytes) throw new FileError(413, "This image is too large to preview.");
    const objectId = createHash(original.hash.length === 64 ? "sha256" : "sha1")
      .update(`blob ${bytes.length}\0`)
      .update(bytes)
      .digest("hex");
    if (objectId !== original.hash)
      throw new FileError(409, "This image changed. Refresh the diff.");
  }
  return { bytes, name: basename(path), ...format };
}
export function extractWordText(bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./word-worker.js", import.meta.url), {
      workerData: bytes,
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new FileError(422, "This Word document took too long to open."));
    }, 15000);
    const finish = (callback) => (value) => {
      clearTimeout(timer);
      void worker.terminate();
      callback(value);
    };
    worker.once(
      "message",
      finish((result) =>
        result.error
          ? reject(new FileError(422, "This Word document could not be read."))
          : resolve(result.text),
      ),
    );
    worker.once(
      "error",
      finish(() =>
        reject(new FileError(422, "This Word document could not be read.")),
      ),
    );
    worker.once("exit", (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new FileError(422, "This Word document could not be read."));
      }
    });
  });
}
