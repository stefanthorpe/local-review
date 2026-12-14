const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  locateSuggestion,
  renderSuggestion,
} = require("../../out/features/comment/utils/suggestion");

const s = (before, after) => ({ before, after });

test("a changed line count renders a fenced diff: removed lines with - and added lines with +", () => {
  assert.equal(renderSuggestion(s("a\nb", "c"), false), "```diff\n- a\n- b\n+ c\n```");
});

test("an empty after is a deletion: a fenced diff with only removed lines", () => {
  assert.equal(renderSuggestion(s("gone", ""), false), "```diff\n- gone\n```");
});

test("the fence is longer than any backtick run in the suggestion", () => {
  const out = renderSuggestion(s("x", "```js\ny\n```"), false);
  assert.ok(out.startsWith("````diff\n"));
  assert.ok(out.endsWith("\n````"));
});

test("a stale suggestion says so after the diff", () => {
  const out = renderSuggestion(s("a", "b\nc"), true);
  assert.match(out, /^```diff\n- a\n\+ b\n\+ c\n```\n\n/);
  assert.match(out, /stale/i);
  assert.match(out, /cannot be applied/);
});

test("a bare carriage return does not hide lines", () => {
  assert.equal(renderSuggestion(s("a\rb", "c"), false), "```diff\n- a\n- b\n+ c\n```");
  assert.equal(renderSuggestion(s("a\r\nb", "c"), false), "```diff\n- a\n- b\n+ c\n```");
});

const PROSE = "the quick brown fox jumps over the lazy dog";

test("equal line counts mark the change inside the line, in wrapping Markdown", () => {
  const out = renderSuggestion(s(PROSE, PROSE.replace("brown fox", "red cat")), false);
  assert.equal(out, "the quick ~~brown fox~~ **red cat** jumps over the lazy dog");
  assert.doesNotMatch(out, /```/);
});

test("a two-word change in a long line marks only those words and keeps the rest", () => {
  const words = Array.from({ length: 30 }, (_, i) => `word${i}`);
  const before = words.join(" ");
  const after = words.map((w) => (w === "word12" ? "CHANGED" : w)).join(" ");
  assert.ok(before.length <= 200);
  const out = renderSuggestion(s(before, after), false);
  assert.equal(out, before.replace("word12", "~~word12~~ **CHANGED**"));
  assert.equal(out.match(/~~/g).length, 2);
  assert.equal(out.match(/\*\*/g).length, 2);
});

test("a change inside a word marks the whole word", () => {
  assert.equal(
    renderSuggestion(s("it is colour here", "it is color here"), false),
    "it is ~~colour~~ **color** here",
  );
});

test("a pure insertion inside a line is marked as added only", () => {
  assert.equal(renderSuggestion(s("a b c", "a b x c"), false), "a b **x** c");
  assert.equal(renderSuggestion(s("foo", "foo bar"), false), "foo **bar**");
});

test("a pure deletion inside a line is marked as removed only", () => {
  assert.equal(renderSuggestion(s("a b c", "a c"), false), "a ~~b~~ c");
});

test("unchanged lines of a multi-line suggestion are plain context, each its own paragraph", () => {
  const out = renderSuggestion(s("one\ntwo is here\nthree", "one\ntwo was here\nthree"), false);
  assert.equal(out, "one\n\ntwo ~~is~~ **was** here\n\nthree");
});

test("a line of 200 characters or fewer is never truncated", () => {
  const line = `${"x".repeat(100)} old ${"y".repeat(95)}`;
  assert.equal(line.length, 200);
  const out = renderSuggestion(s(line, line.replace("old", "new")), false);
  assert.ok(out.startsWith("x".repeat(100)));
  assert.ok(out.endsWith("y".repeat(95)));
  assert.ok(!out.includes("…"));
});

test("a longer line keeps about 60 characters of context each side with an ellipsis", () => {
  const left = Array.from({ length: 40 }, (_, i) => `L${i}`).join(" ");
  const right = Array.from({ length: 40 }, (_, i) => `R${i}`).join(" ");
  const out = renderSuggestion(s(`${left} old ${right}`, `${left} new ${right}`), false);
  assert.match(out, /^….{40,66}~~old~~ \*\*new\*\* .{40,66}…$/);
  assert.ok(out.includes("L39 ~~old~~ **new** R0"));
  assert.ok(!out.includes("L0 "));
  assert.ok(!out.includes("R39"));
});

test("document text is shown literally: marks, code, tables, comments and links cannot take effect", () => {
  const hostile = "x **bold** ~~s~~ `code` a|b <!-- [l](http://e.com) &amp; _u_ \\ end";
  const out = renderSuggestion(s(hostile, hostile.replace("end", "fin")), false);
  assert.ok(out.includes("\\*\\*bold\\*\\*"));
  assert.ok(out.includes("\\~\\~s\\~\\~"));
  assert.ok(out.includes("\\`code\\`"));
  assert.ok(out.includes("a\\|b"));
  assert.ok(out.includes("\\<!--"));
  assert.doesNotMatch(out, /(?<!\\)<!--/);
  assert.ok(out.includes("\\[l\\](http\\://e.com)"));
  assert.ok(out.includes("\\&amp;"));
  assert.ok(out.includes("\\_u\\_"));
  assert.ok(out.includes("\\\\ ~~end~~ **fin**"));
});

test("a line that starts like block Markdown is escaped at its start", () => {
  const out = renderSuggestion(s("# a\n> b\n- c\n1. d\n+ e", "# a\n> b\n- c\n1. d\n+ f"), false);
  assert.equal(out, "\\# a\n\n\\> b\n\n\\- c\n\n1\\. d\n\n\\+ ~~e~~ **f**");
});

test("leading indentation cannot turn a line into a code block", () => {
  const out = renderSuggestion(s("    code a", "    code b"), false);
  assert.ok(!out.startsWith(" "));
  assert.ok(out.includes("code ~~a~~ **b**"));
});

test("a whitespace-only change falls back to the fenced diff", () => {
  assert.equal(renderSuggestion(s("a  b", "a b"), false), "```diff\n- a  b\n+ a b\n```");
});

test("a single match is found with its replacement span", () => {
  const text = "one\ntwo\nthree\n";
  assert.deepEqual(locateSuggestion(text, s("two", "2"), 0), { start: 4, end: 7, after: "2" });
});

test("with several matches the one nearest the pinned line wins, and a tie goes to the earlier", () => {
  const text = "x\nfoo\nmid\nfoo\nmid\nmid\nfoo\n";
  assert.equal(locateSuggestion(text, s("foo", "f"), 0)?.start, text.indexOf("foo"));
  assert.equal(locateSuggestion(text, s("foo", "f"), 4)?.start, text.indexOf("foo", 10));
  assert.equal(locateSuggestion(text, s("foo", "f"), 5)?.start, text.lastIndexOf("foo"));
  // Lines 0 and 2 are equally far from line 1; the earlier one is taken.
  assert.equal(locateSuggestion("foo\nmid\nfoo\n", s("foo", "f"), 1)?.start, 0);
});

test("text that is not there is not found", () => {
  assert.equal(locateSuggestion("a\nb\n", s("zzz", "y"), 0), undefined);
});

test("a match must cover whole lines, not part of one", () => {
  assert.equal(locateSuggestion("foobar\n", s("foo", "x"), 0), undefined);
  assert.equal(locateSuggestion("barfoo\n", s("foo", "x"), 0), undefined);
  assert.equal(locateSuggestion("a\nfoo\n", s("foo", "x"), 0)?.start, 2);
  assert.equal(locateSuggestion("foo", s("foo", "x"), 0)?.start, 0);
});

test("a multi-line before matches across lines", () => {
  const text = "a\nb\nc\nd\n";
  assert.deepEqual(locateSuggestion(text, s("b\nc", "z"), 0), { start: 2, end: 5, after: "z" });
});

test("a CRLF document is matched, and the replacement keeps its line endings", () => {
  const text = "a\r\nb\r\nc\r\n";
  assert.deepEqual(locateSuggestion(text, s("b\nc", "x\ny"), 0), {
    start: 3,
    end: 7,
    after: "x\r\ny",
  });
});

test("replacement text is taken literally, not as a replace pattern", () => {
  assert.equal(locateSuggestion("a\n", s("a", "$& $1 $$"), 0)?.after, "$& $1 $$");
});

test("deleting a middle line takes its line break, so no blank line is left", () => {
  const text = "one\ntwo\nthree\n";
  assert.deepEqual(locateSuggestion(text, s("two", ""), 0), { start: 4, end: 8, after: "" });
});

test("deleting the last line takes its own break when the file ends with one", () => {
  assert.deepEqual(locateSuggestion("a\nb\n", s("b", ""), 0), { start: 2, end: 4, after: "" });
});

test("deleting the last line of a file with no final newline takes the break before it", () => {
  assert.deepEqual(locateSuggestion("a\nb", s("b", ""), 0), { start: 1, end: 3, after: "" });
});

test("the same holds for CRLF documents", () => {
  assert.deepEqual(locateSuggestion("a\r\ntwo\r\nc\r\n", s("two", ""), 0), {
    start: 3,
    end: 8,
    after: "",
  });
  assert.deepEqual(locateSuggestion("a\r\nb\r\n", s("b", ""), 0), { start: 3, end: 6, after: "" });
  assert.deepEqual(locateSuggestion("a\r\nb", s("b", ""), 0), { start: 1, end: 4, after: "" });
});

test("deleting the only line leaves an empty file", () => {
  assert.deepEqual(locateSuggestion("a", s("a", ""), 0), { start: 0, end: 1, after: "" });
  assert.deepEqual(locateSuggestion("a\n", s("a", ""), 0), { start: 0, end: 2, after: "" });
});

test("deleting several lines takes one break", () => {
  assert.deepEqual(locateSuggestion("a\nb\nc\nd\n", s("b\nc", ""), 0), {
    start: 2,
    end: 6,
    after: "",
  });
});

test("a candidate is tried only at line starts, so a long repetitive line is scanned once", () => {
  const text = "a".repeat(2_000_000);
  const started = Date.now();
  assert.equal(locateSuggestion(text, s("a".repeat(5000), "x"), 0), undefined);
  assert.ok(Date.now() - started < 1000, "the scan took too long");
});

test("a pinned line far from the first match still picks the nearest on a large document", () => {
  const text = `${"filler\n".repeat(5000)}foo\n${"filler\n".repeat(5000)}foo\n`;
  assert.equal(locateSuggestion(text, s("foo", "f"), 10000)?.start, text.lastIndexOf("foo"));
  assert.equal(locateSuggestion(text, s("foo", "f"), 5000)?.start, text.indexOf("foo"));
});

test("a bare carriage return in before is read as a line break", () => {
  assert.equal(locateSuggestion("a\nb\nc\n", s("a\rb", "x"), 0)?.after, "x");
  assert.deepEqual(locateSuggestion("a\nb\nc\n", s("a\rb", "x"), 0), {
    start: 0,
    end: 3,
    after: "x",
  });
});
