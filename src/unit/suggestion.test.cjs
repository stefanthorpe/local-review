const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  locateSuggestion,
  renderSuggestion,
} = require("../../out/features/comment/utils/suggestion");

const s = (before, after) => ({ before, after });

test("the diff block prefixes removed lines with - and added lines with +", () => {
  assert.equal(renderSuggestion(s("a\nb", "c"), false), "```diff\n- a\n- b\n+ c\n```");
});

test("an empty after is a deletion: only removed lines are shown", () => {
  assert.equal(renderSuggestion(s("gone", ""), false), "```diff\n- gone\n```");
});

test("the fence is longer than any backtick run in the suggestion", () => {
  const out = renderSuggestion(s("x", "```js\ny\n```"), false);
  assert.ok(out.startsWith("````diff\n"));
  assert.ok(out.endsWith("\n````"));
});

test("a stale suggestion says so after the diff", () => {
  const out = renderSuggestion(s("a", "b"), true);
  assert.match(out, /^```diff\n- a\n\+ b\n```\n\n/);
  assert.match(out, /stale/i);
  assert.match(out, /cannot be applied/);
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
