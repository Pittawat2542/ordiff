import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DiffView } from "../src/diff-view.tsx";
import { highlightDiff } from "../src/lib/highlight.ts";

test("an insertion uses the context once and keeps its multiline syntax", () => {
  let reads = 0;
  const lines = highlightDiff({
    path: "review.ts",
    lines: [
      { type: "context", get text() { reads++; return "/* note"; } },
      { type: "add", text: "added */" },
    ],
  });
  assert.deepEqual(lines[1], [{ text: "added */", className: "token-comment" }]);
  assert.equal(reads, 1);
});

function renderDiff(path, lines, overrides) {
  const section = { id: "test", path, role: "Code", language: "Code", lines, ...overrides };
  return renderToStaticMarkup(createElement(DiffView, { section }));
}

const added = (text, index = 0) => ({ type: "add", old: null, new: index + 1, text });

test("repository filenames and source code render as escaped text", () => {
  const injection = "<img src=x onerror=alert(1)>";
  const html = renderDiff(injection + ".js", [added(injection)], {
    language: "JavaScript", symbol: "<script>alert(1)</script>",
  });
  assert.doesNotMatch(html, /<img|<script/);
  assert.ok(html.includes("&lt;img"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("source highlighting preserves keywords, strings, and comments as escaped text", () => {
  const html = renderDiff("run.ts", [
    added('export const status = "failed"; // safe <tag>'),
  ], { language: "TypeScript" });
  assert.ok(html.includes('<span class="token-keyword">export</span>'));
  assert.ok(
    html.includes('<span class="token-string">&quot;failed&quot;</span>'),
  );
  assert.ok(
    html.includes('<span class="token-comment">// safe &lt;tag&gt;</span>'),
  );
});

test("syntax highlighting understands Python and multiline comments independently on each diff side", () => {
  const python = renderDiff("review.py", ["def review(value):", "    return True"].map(added));
  assert.match(python, /class="token-keyword">def</);
  const comment = renderDiff("review.ts", [
    { type: "remove", old: 1, new: null, text: "/* original comment" },
    { type: "remove", old: 2, new: null, text: "return false; */" },
    added("const value = true;"),
  ], { language: "TypeScript" });
  assert.match(comment, /class="token-comment">return false; \*\//);
  assert.match(comment, /class="token-keyword">const</);
});
