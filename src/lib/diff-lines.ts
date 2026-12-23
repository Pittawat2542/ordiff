import type {
  DiffLine,
  DiffSection,
  FeedbackAnchor,
  FeedbackComment,
} from "../types";

export function referencesFile(
  anchor: FeedbackAnchor,
  section: DiffSection,
  version = "sample",
) {
  return (
    anchor.snapshotId === version &&
    anchor.fileId === (section.fileId || section.id) &&
    anchor.path === section.path
  );
}

const noCounts = { before: new Map<number, number>(), after: new Map<number, number>() };

export function countLineComments(
  comments: FeedbackComment[],
  section: DiffSection,
  version?: string,
) {
  let counts: typeof noCounts | undefined;
  for (const { anchor } of comments) {
    if (
      !anchor?.startLine ||
      !anchor.side ||
      !referencesFile(anchor, section, version)
    )
      continue;
    const end = anchor.endLine ?? anchor.startLine;
    // Ranges are limited to 100 lines, including browser-local sample data.
    if (end - anchor.startLine >= 100) continue;
    counts ??= { before: new Map(), after: new Map() };
    const side = counts[anchor.side];
    for (let n = anchor.startLine; n <= end; n++)
      side.set(n, (side.get(n) || 0) + 1);
  }
  return counts ?? noCounts;
}

// Match corresponding lines only within one edit. Context separates edits,
// and identical +/- pairs can represent a change to the final newline.
export function whitespaceOnly(lines: DiffLine[]) {
  let changed = false;
  let i = 0;
  while (i < lines.length) {
    if (lines[i].type === "context") {
      i++;
      continue;
    }
    const start = i;
    while (lines[i]?.type === "remove") i++;
    const added = i;
    while (lines[i]?.type === "add") i++;
    if (added === start || added - start !== i - added) return false;
    for (let j = 0; j < i - added; j++) {
      if (!!lines[start + j].noNewline !== !!lines[added + j].noNewline)
        return false;
      const before = lines[start + j].text;
      const after = lines[added + j].text;
      if (before === after || before.trim() !== after.trim()) return false;
      changed = true;
    }
  }
  return changed;
}

export type Match = { row: number; column: number };
const MATCH_LIMIT = 20_000;
export const HIGHLIGHT_WINDOW = 128;

export function findMatches(lines: DiffLine[], query: string) {
  const matches: Match[] = [];
  const needle = query.toLowerCase();
  if (needle) {
    for (let row = 0; row < lines.length; row++) {
      const text = lines[row].text.toLowerCase();
      let column = text.indexOf(needle);
      while (column !== -1) {
        if (matches.length === MATCH_LIMIT) return { matches, truncated: true };
        matches.push({ row, column });
        column = text.indexOf(needle, column + needle.length);
      }
    }
  }
  return { matches, truncated: false };
}

// Keep full match navigation while bounding DOM work on dense source lines.
export function highlightWindow(matches: Match[], start: number) {
  const window = new Map<number, Match[]>();
  for (const match of matches.slice(start, start + HIGHLIGHT_WINDOW)) {
    const row = window.get(match.row);
    if (row) row.push(match);
    else window.set(match.row, [match]);
  }
  return window;
}

// Old session caches can contain disjoint blocks in the order they were read.
// Require both coordinates to line up before displaying each adjacent row.
export function withContext(base: DiffLine[], extra: DiffLine[]) {
  if (!extra.length) return base;
  const rows = new Map(extra.map((line) => [`${line.old}:${line.new}`, line]));
  function collect(edge: DiffLine | undefined, step: number) {
    const result: DiffLine[] = [];
    if (!edge?.old || !edge.new) return result;
    for (let i = 1; i <= rows.size; i++) {
      const line = rows.get(`${edge.old + i * step}:${edge.new + i * step}`);
      if (!line) break;
      result.push(line);
    }
    return result;
  }
  return [
    ...collect(base[0], -1).reverse(),
    ...base,
    ...collect(base.at(-1), 1),
  ];
}

export type TextLine = { number: number; text: string; noNewline?: boolean };

// Walk outwards from the hunk. A nearby edit ends the contiguous run.
export function adjacentContext(
  before: TextLine[],
  after: TextLine[],
  above: boolean,
): DiffLine[] {
  const result: DiffLine[] = [];
  for (let i = 0; i < Math.min(before.length, after.length); i++) {
    const oldLine = above ? before[before.length - 1 - i] : before[i];
    const newLine = above ? after[after.length - 1 - i] : after[i];
    if (
      oldLine.text !== newLine.text ||
      !!oldLine.noNewline !== !!newLine.noNewline
    )
      break;
    result.push({
      type: "context",
      text: oldLine.text,
      old: oldLine.number,
      new: newLine.number,
      ...(oldLine.noNewline ? { noNewline: true } : {}),
    });
  }
  return above ? result.reverse() : result;
}
