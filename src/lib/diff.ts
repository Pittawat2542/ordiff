import type { DiffSection } from "../types";

export function changeCounts(sections: DiffSection[]) {
  return sections.reduce(
    (counts, section) => {
      for (const line of section.lines || []) {
        if (line.type === "add") counts.add++;
        if (line.type === "remove") counts.remove++;
      }
      return counts;
    },
    { add: 0, remove: 0 },
  );
}

// Git keeps the hunk header as the anchor for exported comments. In the
// workspace show the trailing symbol and the line numbers readers can see.
export function sectionLocation(section: DiffSection) {
  const name = section.symbol?.replace(/^@@ .*? @@\s*/, "").trim();
  const lines = section.lines || [];
  const start = lines.find((line) => !line.extra && line.new !== null);
  const side = start ? "new" : "old";
  const first =
    start?.new ?? lines.find((line) => !line.extra && line.old !== null)?.old;
  let last = first;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].extra && lines[i][side] !== null) {
      last = lines[i][side];
      break;
    }
  }
  const range =
    first == null ? "" : first === last ? String(first) : `${first}–${last}`;
  const label =
    name ||
    (range
      ? `${first === last ? "Line" : "Lines"} ${range}`
      : "Changed section");
  return { name, label, range };
}
