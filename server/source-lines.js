// Snapshot files are immutable. A sparse offset table avoids splitting or
// retaining millions of strings just to display one page or quote a range.
const indexes = new WeakMap();
const stride = 256;

export function sourceLines(file, side, start, limit) {
  const text = file[`${side}Text`];
  if (typeof text !== "string") return null;
  let index = indexes.get(file);
  if (!index) indexes.set(file, (index = {}));
  if (!index[side]) {
    const offsets = [];
    let count = 0;
    for (let pos = 0; pos < text.length;) {
      if (count++ % stride === 0) offsets.push(pos);
      const end = text.indexOf("\n", pos);
      if (end < 0) break;
      pos = end + 1;
    }
    index[side] = { offsets, count };
  }
  const { offsets, count } = index[side];
  const first = Math.trunc(start - 1);
  const stop = Math.min(count, Math.trunc(start - 1 + limit));
  const block = Math.floor(first / stride);
  let pos = offsets[block];
  const rows = [];
  for (let i = block * stride; i < stop; i++) {
    const end = text.indexOf("\n", pos);
    if (i >= first) rows.push(text.slice(pos, end < 0 ? text.length : end));
    pos = end + 1;
  }
  return { totalLines: count, rows, noNewline: !text.endsWith("\n") };
}
