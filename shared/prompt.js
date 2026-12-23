export const MAX_GENERAL_LENGTH = 50_000;
export const MAX_COMMENT_LENGTH = 50_000;

// Hash the records as displayed, including revisions and captured references.
// Sending a digest keeps a large preview out of the 1 MiB request body.
export async function publicationInput(
  workspace,
  cycle,
  feedback,
  comments,
  includeGeneral,
  markdown,
) {
  const preview = JSON.stringify([
    workspace.repositoryId,
    workspace.comparisonId,
    cycle.resetId ?? null,
    cycle.pass.id,
    workspace.version,
    includeGeneral ? [feedback.revision, feedback.general] : null,
    comments,
    markdown,
  ]);
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(preview),
  );
  return {
    commentIds: comments.map((c) => c.id),
    includeGeneral,
    previewDigest: Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  };
}

export const intentLabels = { change: "Change", keep: "Keep", note: "Note" };

export function sectionReference(section) {
  const range = ([start, end]) => `L${start}${start === end ? "" : `–${end}`}`;
  return [
    section.oldRange && `original ${range(section.oldRange)}`,
    section.newRange && `working ${range(section.newRange)}`,
  ].filter(Boolean).join("; ");
}

/**
 * @template {{path: string, text: string}} T
 * @param {{comments: T[]}} state
 */
export function feedbackFiles(state) {
  /** @type {Map<string, T[]>} */
  const files = new Map();
  for (const comment of state.comments) {
    if (!comment.text.trim()) continue;
    const comments = files.get(comment.path);
    if (comments) comments.push(comment);
    else files.set(comment.path, [comment]);
  }
  return [...files]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, comments]) => ({ path, comments }));
}

// Each immutable snapshot has its own index, shared across previews and edits.
const references = new WeakMap();

export function feedbackStatus(comment, { sections, version }) {
  let index = references.get(sections);
  if (!index) {
    const paths = new Set(), byId = new Map();
    for (const { id, path } of sections) {
      paths.add(path);
      byId.set(id, path);
    }
    references.set(sections, (index = { paths, byId }));
  }
  if (!index.paths.has(comment.path)) return "missing-file";
  if (comment.anchor && comment.anchor.snapshotId !== version) return "stale-section";
  if (comment.section && index.byId.get(comment.section.id) !== comment.path)
    return "stale-section";
  return "current";
}

export function formatPrompt(workspace, files, general) {
  if (!files.length && !general) return "";
  const parts = [
    "# Review feedback",
    "Apply the requested changes below. Preserve the behavior described under Keep; use Note comments as context. Follow the general instructions where provided. Inspect the current files before editing, run relevant checks, and summarize the changes.",
    `Repository: ${workspace.repo.path}\nBranch: ${workspace.repo.branch}`,
  ];
  if (general) parts.push(`## General instructions\n\n${general}`);
  for (const file of files) {
    parts.push(`## File: ${file.path}`);
    for (const comment of file.comments) {
      const status = feedbackStatus(comment, workspace);
      const lines = comment.section && sectionReference(comment.section);
      const context = comment.anchor
        ? `Captured ${comment.anchor.side} L${comment.anchor.startLine}–${comment.anchor.endLine}\n${comment.anchor.quote || ""}`
        : comment.section
          ? `Section: ${comment.section.hunk}${lines ? `\nLines: ${lines}` : ""}`
          : "Whole file";
      const warning =
        status === "current"
          ? ""
          : `\nReference needs rechecking: ${status === "missing-file" ? "file is no longer in the current diff" : "section is no longer in the current diff"}.${comment.section ? ` Captured from diff ${comment.section.version}.` : ""}`;
      parts.push(
        `### ${intentLabels[comment.intent]}\n\n${context}${warning}\n\n${comment.text}`,
      );
    }
  }
  return parts.join("\n\n") + "\n";
}
