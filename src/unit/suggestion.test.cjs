const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  locateSuggestion,
  renderSuggestion: render,
  suggestionInCode,
} = require("../../out/features/comment/utils/suggestion");

// The word view is for Markdown documents only, so the tests below render as Markdown unless a
// language is given.
const renderSuggestion = (suggestion, stale, language = "markdown") =>
  render(suggestion, stale, language);

const s = (before, after) => ({ before, after });

test("a changed block count renders a fenced diff: removed lines with - and added lines with +", () => {
  assert.equal(renderSuggestion(s("# a\n# b", "# c"), false), "```diff\n- # a\n- # b\n+ # c\n```");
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
  const out = renderSuggestion(s("a", "# b\n# c"), true);
  assert.match(out, /^```diff\n- a\n\+ # b\n\+ # c\n```\n\n/);
  assert.match(out, /stale/i);
  assert.match(out, /cannot be applied/);
});

test("a bare carriage return does not hide lines", () => {
  assert.equal(renderSuggestion(s("# a\r# b", "# c"), false), "```diff\n- # a\n- # b\n+ # c\n```");
  assert.equal(
    renderSuggestion(s("# a\r\n# b", "# c"), false),
    "```diff\n- # a\n- # b\n+ # c\n```",
  );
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

test("consecutive prose lines are one paragraph: a line break counts as a space", () => {
  const out = renderSuggestion(s("one\ntwo is here\nthree", "one\ntwo was here\nthree"), false);
  assert.equal(out, "one two ~~is~~ **was** here three");
});

// Hard-wraps a paragraph the way an agent re-wrapping it would, at about 50 characters.
const wrap = (text, width = 50) => {
  const out = [];
  let current = "";
  for (const word of text.split(" ")) {
    if (current && `${current} ${word}`.length > width) {
      out.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  return [...out, current].join("\n");
};
const PARA =
  "Users also cannot reach the billing page from the settings menu without first opening the account " +
  "dialog and choosing the plan tab.";

test("a phrase inserted near the start of a paragraph that re-wraps to more lines marks only the phrase", () => {
  const before = wrap(PARA, 45);
  const after = wrap(PARA.replace("Users also", "Users and admins also"), 45);
  assert.ok(after.split("\n").length > before.split("\n").length, "the paragraph re-wraps");
  assert.equal(
    renderSuggestion(s(before, after), false),
    PARA.replace("Users also", "Users **and admins** also"),
  );
});

test("a clause deleted from a paragraph that re-wraps within the same lines marks only the clause", () => {
  const before = wrap(PARA);
  const after = wrap(PARA.replace(" from the settings menu", ""));
  assert.equal(before.split("\n").length, after.split("\n").length);
  assert.equal(
    renderSuggestion(s(before, after), false),
    PARA.replace("page from the settings menu without", "page ~~from the settings menu~~ without"),
  );
});

test("two separate one-word edits on one line mark only those two words", () => {
  const line = "Ask someone to book the room at nine on Tuesday for the whole team.";
  assert.equal(
    renderSuggestion(s(line, line.replace("someone", "Priya").replace("whole", "design")), false),
    "Ask ~~someone~~ **Priya** to book the room at nine on Tuesday for the ~~whole~~ **design** team.",
  );
});

test("re-wrapping without a word change marks nothing and falls back to the fence", () => {
  const out = renderSuggestion(s(wrap(PARA, 45), wrap(PARA, 70)), false);
  assert.ok(out.startsWith("```diff\n"));
  assert.doesNotMatch(out, /~~|\*\*/);
});

test("a list item, a table row and a heading each stay on their own line with their escapes", () => {
  const before = "# Plan\n- ship the beta\n| a | b |\nplain text here";
  const after = "# Plan\n- ship the release\n| a | c |\nplain text here";
  assert.equal(
    renderSuggestion(s(before, after), false),
    "\\# Plan\n\n\\- ship the ~~beta~~ **release**\n\n\\| a \\| ~~b~~ **c** \\|\n\nplain text here",
  );
});

test("a hard-wrapped list item's continuation lines belong to that item", () => {
  const before = "- first item runs on\n  to a second line\n- second item";
  const after = "- first item runs on and on\n  to a second line\n- second item";
  assert.equal(
    renderSuggestion(s(before, after), false),
    "\\- first item runs on **and on** to a second line\n\n\\- second item",
  );
});

test("a fenced code line and a block quote keep their own lines", () => {
  const before = "> quoted words\n```js\nconst a = 1;\n```";
  const after = "> quoted text\n```js\nconst b = 1;\n```";
  assert.equal(
    renderSuggestion(s(before, after), false),
    "\\> quoted ~~words~~ **text**\n\n\\`\\`\\`js\n\nconst ~~a~~ **b** = 1;\n\n\\`\\`\\`",
  );
});

test("a blank line between paragraphs stays a separator", () => {
  assert.equal(
    renderSuggestion(s("one two\n\nthree four", "one two\n\nthree five"), false),
    "one two\n\n\u00a0\n\nthree ~~four~~ **five**",
  );
});

test("a change that adds or removes a block falls back to the fence", () => {
  assert.ok(renderSuggestion(s("a b\nc d", "a b\n\nc d"), false).startsWith("```diff\n"));
  assert.ok(renderSuggestion(s("- a\n- b", "- a"), false).startsWith("```diff\n"));
});

test("an indent-only change goes to the fence", () => {
  assert.ok(
    renderSuggestion(s("  indented words", "    indented words"), false).startsWith("```diff\n"),
  );
  assert.ok(renderSuggestion(s("words here", " words here"), false).startsWith("```diff\n"));
});

test("a one-line after of only whitespace goes to the fence", () => {
  assert.equal(renderSuggestion(s("x", "   "), false), "```diff\n- x\n+    \n```");
  assert.equal(renderSuggestion(s("   ", "x"), false), "```diff\n-    \n+ x\n```");
});

test("above the token cap the comparison is skipped and the fence is used", () => {
  const words = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(" ");
  const started = Date.now();
  const over = renderSuggestion(s(words("a", 1600), words("b", 1600)), false);
  assert.ok(over.startsWith("```diff\n"));
  assert.ok(Date.now() - started < 1000, "the cap did not bound the work");
  const under = renderSuggestion(s(words("a", 1000), words("b", 1000)), false);
  assert.ok(under.startsWith("~~"));
});

test("a long unchanged stretch around a change in a long paragraph is shortened to its edges", () => {
  const left = Array.from({ length: 40 }, (_, i) => `L${i}`).join(" ");
  const mid = Array.from({ length: 40 }, (_, i) => `M${i}`).join(" ");
  const right = Array.from({ length: 40 }, (_, i) => `R${i}`).join(" ");
  const out = renderSuggestion(
    s(`${left} x ${mid} y ${right}`, `${left} X ${mid} Y ${right}`),
    false,
  );
  assert.match(
    out,
    /^…L\d+ .*L39 ~~x~~ \*\*X\*\* M0 .*M\d+… M\d+ .*M39 ~~y~~ \*\*Y\*\* R0 .*R\d+…$/,
  );
  assert.ok(!out.includes("M20"));
});

test("a single token longer than the context window is cut mid-token, not dropped", () => {
  const long = "z".repeat(300);
  const out = renderSuggestion(s(`${long} old ${long}`, `${long} new ${long}`), false);
  assert.match(out, /^…z{60} ~~old~~ \*\*new\*\* z{60}…$/);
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

test("a multi-line before is found in time linear in the document, not quadratic", () => {
  const text = "a\n".repeat(100000);
  const before = `${"a\n".repeat(50000)}b`;
  const started = Date.now();
  assert.equal(locateSuggestion(text, s(before, "x"), 0), undefined);
  assert.ok(Date.now() - started < 1000, "the scan took too long");
  const hit = `${text}${before}\n`;
  assert.equal(locateSuggestion(hit, s(before, "x"), 0)?.start, text.length);
});

test("overlapping candidates and a CRLF document are still matched exactly", () => {
  assert.equal(locateSuggestion("a\na\na\nb\n", s("a\na\nb", "x"), 0)?.start, 2);
  assert.equal(locateSuggestion("a\na\na\n", s("a\na", "x"), 2)?.start, 2);
  assert.equal(locateSuggestion("a\r\na\r\nb\r\n", s("a\na\nb", "x"), 0)?.start, 0);
  // Every line but the last must end in CRLF in a CRLF document.
  assert.equal(locateSuggestion("a\r\nb\nc\r\n", s("a\nb\nc", "x"), 0), undefined);
  assert.equal(locateSuggestion("a\r\nb\r", s("a\nb", "x"), 0), undefined);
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

// No Markdown parser is a dependency of this repo, so these assert the exact escaped strings. Each
// comment names what the parser would otherwise do with the text.
const shown = (word) =>
  renderSuggestion(s(`${word} end`, `${word} fin`), false).replace(" ~~end~~ **fin**", "");

test("a bare www address does not become a link: the dot after www is escaped (GFM www autolink)", () => {
  assert.equal(shown("www.x.com/a_b"), "www\\.x.com/a\\_b");
  assert.equal(shown("www.x.com/?a=1&b=2"), "www\\.x.com/?a=1\\&b=2");
  assert.equal(shown("see www.evil.com now"), "see www\\.evil.com now");
  assert.equal(shown("WWW.Evil.com"), "WWW\\.Evil.com");
});

test("a bare email address does not become a link: the @ is escaped (GFM email autolink)", () => {
  assert.equal(shown("first_last@x.com"), "first\\_last\\@x.com");
  assert.equal(shown("mailto:me@x.com"), "mailto:me\\@x.com");
});

test("a bare scheme address does not become a link: the colon before // is escaped (GFM URL autolink)", () => {
  assert.equal(shown("https://x.com/a"), "https\\://x.com/a");
  assert.equal(shown("ftp://x.com"), "ftp\\://x.com");
});

// A fence may be longer than three backticks when the text holds backticks.
const FENCED = /^`{3,}diff\n/;
const TABLE = [
  ["echo cleaning up rm -rf build", "echo cleaning up\nrm -rf /"],
  ["// validate input\nvalidate(input);", "// validate the input validate(input);"],
  ["title: Plan\nversion: 1", "title: Plan version: 2"],
  ["Line one  \nline two here", "Line one\nline two there"],
  ["foo  bar", "baz bar"],
  ["key\tvalue", "kex value"],
  ["a b   ", "a c"],
  ["- item one\n  continued here", "- item one\n        continued there"],
];

test("every row of the hidden-change table goes to the fence for a non-Markdown language", () => {
  for (const [before, after] of TABLE) {
    for (const language of ["typescript", "shellscript", "plaintext", "yaml", "", undefined]) {
      const out = render(s(before, after), false, language);
      assert.ok(FENCED.test(out), JSON.stringify([before, after, language]));
    }
  }
});

test("in Markdown only a soft wrap may be swallowed: the first two rows are soft wraps, the rest go to the fence", () => {
  assert.equal(renderSuggestion(s(...TABLE[0]), false), "echo cleaning up rm -rf ~~build~~ **/**");
  assert.equal(
    renderSuggestion(s(...TABLE[1]), false),
    "// validate **the** input validate(input);",
  );
  for (const [before, after] of TABLE.slice(2)) {
    assert.ok(FENCED.test(renderSuggestion(s(before, after), false)), JSON.stringify(before));
  }
});

test("any other whitespace difference sends a Markdown suggestion to the fence", () => {
  const cases = [
    ["one two\nthree", "one two three\r\nfour"],
    ["one\r\ntwo three", "one\ntwo there"],
    ["one\rtwo three", "one two there"],
    ["one two three", "one two there"],
    ["one two three", "one​two there"],
    ["one two three", "one two there"],
    ["one two\nthree four", "one two\\\nthree five"],
    ["one two  three", "one two  four"],
    ["one two three", "one two four "],
    ["one\ttwo", "one\tthree"],
    ["- a b\n  c d", "- a b\n   c e"],
    ["- a b\n  c d", "- a b\n c e"],
  ];
  for (const [before, after] of cases) {
    assert.ok(FENCED.test(renderSuggestion(s(before, after), false)), JSON.stringify(before));
  }
});

test("a line-ending-only difference is a no-change, not a word view", () => {
  assert.ok(FENCED.test(renderSuggestion(s("a b\r\nc", "a b\nc"), false)));
});

test("a list item's soft wrap at its content indent is still swallowed in Markdown", () => {
  assert.equal(
    renderSuggestion(s("1. one two\n   three four", "1. one two three five"), false),
    "1\\. one two three ~~four~~ **five**",
  );
});

test("front matter, HTML and code are never joined", () => {
  const cases = [
    ["---\ntitle: a\n---", "--- title: b ---"],
    ["title: a\nowner: me", "title: a owner: you"],
    ["<div>\nhello there", "<div> hello here"],
    ["```\nfoo bar\n```", "``` foo bar ```"],
  ];
  for (const [before, after] of cases) {
    assert.ok(FENCED.test(renderSuggestion(s(before, after), false)), JSON.stringify(before));
  }
});

// A pseudo-random generator, so a failure repeats.
const generator = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const PIECES = [
  "a",
  "b",
  "ab",
  "foo",
  " ",
  " ",
  "  ",
  "\t",
  "\n",
  "\n",
  "\r\n",
  "\r",
  " ",
  "​",
  " ",
  "- ",
  "1. ",
  "  ",
  "   ",
  "\\",
  "# ",
  "| ",
  "> ",
  "k: ",
  "<b>",
  "`",
  "*",
  "~",
];
const unescape = (text) => text.replace(/\\(.)/gs, "$1");
// Reads a word view back as the two strings it claims to show: the unchanged and removed words
// (before), the unchanged and added words (after). Written apart from the code under test.
const readBack = (shown) => {
  const sides = { before: [], after: [] };
  for (const block of shown.split("\n\n")) {
    const indent = /^ */.exec(block)[0].length;
    const body = block.slice(indent);
    const parts = { before: [], after: [] };
    const piece = /~~((?:\\.|[^\\~])*)~~|\*\*((?:\\.|[^\\*])*)\*\*|((?:\\.|[^\\~*])+)/gs;
    let at = 0;
    for (const m of body.matchAll(piece)) {
      assert.equal(m.index, at, `unparsed text in ${JSON.stringify(shown)}`);
      at = m.index + m[0].length;
      if (m[1] !== undefined) {
        parts.before.push(unescape(m[1]));
      } else if (m[2] !== undefined) {
        parts.after.push(unescape(m[2]));
      } else {
        parts.before.push(unescape(m[3]));
        parts.after.push(unescape(m[3]));
      }
    }
    for (const side of ["before", "after"]) {
      const text = parts[side].join(" ").replace(/ {2,}/g, " ").trim();
      sides[side].push(body === "" ? "" : " ".repeat(indent) + text);
    }
  }
  return { before: sides.before.join("\n"), after: sides.after.join("\n") };
};
// True when `shown` equals `real` except that single spaces stand where a line break was: each
// shown line is a real line followed by " " and the next real line (indent dropped) any number of
// times, and a dropped indent is empty or a list item's content offset.
const onlySoftWraps = (shown, real) => {
  const want = real.split("\n");
  let next = 0;
  for (const line of shown.split("\n")) {
    const head = want[next++];
    if (head === undefined || !line.startsWith(head)) {
      return false;
    }
    let rest = line.slice(head.length);
    while (rest !== "") {
      const row = want[next++];
      if (row === undefined) {
        return false;
      }
      const dropped = /^ */.exec(row)[0].length;
      const marker = /^ *(?:[-*+]|\d+[.)]) /.exec(head);
      const expected = marker ? marker[0].length : 0;
      if (dropped !== expected || !rest.startsWith(` ${row.slice(dropped)}`)) {
        return false;
      }
      rest = rest.slice(1 + row.length - dropped);
    }
  }
  return next === want.length;
};
const randomText = (random) => {
  let out = "";
  for (let n = 1 + Math.floor(random() * 14); n > 0; n--) {
    out += PIECES[Math.floor(random() * PIECES.length)];
  }
  return out;
};
const mutate = (random, text) => {
  const at = Math.floor(random() * (text.length + 1));
  const piece = PIECES[Math.floor(random() * PIECES.length)];
  return random() < 0.5
    ? text.slice(0, at) + piece + text.slice(at)
    : text.slice(0, at) + text.slice(at + 1);
};

test("property: whenever the word view is returned both sides are rebuilt, apart from soft wraps; other languages never get it", () => {
  const random = generator(20261214);
  let wordViews = 0;
  for (let n = 0; n < 20000; n++) {
    const before = randomText(random);
    const after = n % 2 === 0 ? mutate(random, mutate(random, before)) : randomText(random);
    if (!before || before.endsWith("\n") || before.endsWith("\r") || after === before) {
      continue;
    }
    const input = JSON.stringify([before, after]);
    for (const language of ["typescript", "plaintext", "yaml", "", "Markdown", "mdx"]) {
      assert.ok(FENCED.test(render(s(before, after), false, language)), `${language} ${input}`);
    }
    const out = render(s(before, after), false, "markdown");
    if (FENCED.test(out)) {
      continue;
    }
    wordViews++;
    const back = readBack(out);
    assert.ok(onlySoftWraps(back.before, before), `before ${input} ${JSON.stringify(back)}`);
    assert.ok(onlySoftWraps(back.after, after), `after ${input} ${JSON.stringify(back)}`);
  }
  assert.ok(wordViews > 100, `only ${wordViews} word views were exercised`);
});

test("a mostly rewritten sentence reads as at most two change pairs, not confetti", () => {
  const out = renderSuggestion(
    s(
      "We should ship the beta to all users at the end of next week",
      "Ship it to everyone as soon as the legal review is done",
    ),
    false,
  );
  assert.ok((out.match(/~~/g) ?? []).length <= 4, out);
  assert.ok(out.startsWith("~~"), out);
});

test("a short unchanged run between two changes is folded into one pair", () => {
  assert.equal(
    renderSuggestion(s("one two three four five six seven", "one 2 three 4 five six seven"), false),
    "one ~~two three four~~ **2 three 4** five six seven",
  );
  assert.equal(
    renderSuggestion(s("one two three four five six", "one 2 three four 5 six"), false),
    "one ~~two three four five~~ **2 three four 5** six",
  );
});

test("an unchanged run of three words keeps two separate pairs", () => {
  assert.equal(
    renderSuggestion(s("one two three four five six", "one 2 three four five 6"), false),
    "one ~~two~~ **2** three four five ~~six~~ **6**",
  );
});

test("the fence shows unchanged leading and trailing lines as context", () => {
  assert.equal(
    render(s("- one", "- one\n- two"), false, "markdown"),
    "```diff\n  - one\n+ - two\n```",
  );
  assert.equal(
    render(s("a\nb\nc\nd", "a\nB\nC\nd"), false, "typescript"),
    "```diff\n  a\n- b\n- c\n+ B\n+ C\n  d\n```",
  );
  assert.equal(render(s("a\nb", "x\ny"), false, "typescript"), "```diff\n- a\n- b\n+ x\n+ y\n```");
  assert.equal(render(s("a\nb", ""), false, "typescript"), "```diff\n- a\n- b\n```");
});

test("a suggestion with 200,000 backtick runs renders without throwing", () => {
  const heavy = "`a".repeat(200000);
  const out = render(s("x", heavy), false, "typescript");
  assert.ok(out.startsWith("``diff\n") || out.startsWith("```diff\n"));
  assert.ok(out.endsWith("`"));
});

test("a setext underline of any length and a thematic break with inner spaces never join", () => {
  for (const [before, after] of [
    ["Release notes\n--\nShipped the old parser.", "Release notes -- Shipped the new parser."],
    ["Totals = the old sum", "Totals\n=\nthe new sum"],
    ["one\n_ _ _\ntwo old", "one _ _ _ two new"],
    ["one\n- - -\ntwo old", "one - - - two new"],
    ["one\n* * *\ntwo old", "one * * * two new"],
  ]) {
    assert.ok(FENCED.test(renderSuggestion(s(before, after), false)), before);
  }
});

test("a key line inside an open paragraph or list item stays in it; a key block is still fenced", () => {
  const before =
    "The release needs one thing: that every\nagent: a schedule and an owner are\nnamed old before it ships.";
  const after =
    "The release needs one thing: that every agent: a schedule and an owner are named new before it ships.";
  assert.equal(
    renderSuggestion(s(before, after), false),
    "The release needs one thing: that every agent: a schedule and an owner are named ~~old~~ **new** before it ships.",
  );
  assert.ok(
    FENCED.test(renderSuggestion(s("title: Plan\nversion: 1", "title: Plan version: 2"), false)),
  );
});

test("a fence opened on a list-marker or block-quote line is code to the classifier too", () => {
  for (const [before, after] of [
    ["1. ```sh\n   set -e\n   cd build", "1. ```sh\n   set -e cd dist"],
    ["- ```sh\n  make clean\n  make all", "- ```sh make clean\n  make everything"],
    ["> ```sh\n> set -e\n> cd build", "> ```sh\n> set -e cd dist"],
    ["- > ```sh\n  > set -e\n  > cd build", "- > ```sh\n  > set -e cd dist"],
  ]) {
    assert.ok(FENCED.test(renderSuggestion(s(before, after), false)), before);
  }
});

// Plain reference readings of "which lines are code", written apart from the implementation. The
// document is padded line by line with trailing spaces, which no fence or block rule reads, so each
// line occurs once and can be asked about alone.
const BOX = /^ {0,3}(?:>|[-*+]|\d+[.)])(?: |$)/;
const referenceMarks = (rows, strict, keep = false) => {
  const marked = rows.map(() => false);
  let open = null;
  for (const [i, row] of rows.entries()) {
    let rest = row;
    for (let m = keep ? null : (strict ? BOX : /^\s*(?:>|[-*+]|\d+[.)])\s*/).exec(rest); m; ) {
      rest = rest.slice(m[0].length);
      m = (strict ? BOX : /^\s*(?:>|[-*+]|\d+[.)])\s*/).exec(rest);
    }
    rest = strict ? rest : rest.trimStart();
    if (open) {
      marked[i] = true;
      const closer = strict ? /^ {0,3}(\S+)\s*$/.exec(rest) : /^(\S+)\s*$/.exec(rest);
      if (closer && closer[1][0] === open[0] && closer[1].length >= open.length) {
        if ([...closer[1]].every((c) => c === open[0])) {
          open = null;
        }
      }
      continue;
    }
    const head = (strict ? /^ {0,3}(`{3,}|~{3,})(.*)$/ : /^(`{3,}|~{3,})(.*)$/).exec(rest);
    if (head && !(strict && head[1][0] === "`" && head[2].includes("`"))) {
      open = head[1];
      marked[i] = true;
    }
  }
  return marked;
};

test("property: codeLines marks the union of four readings of fences (markers stripped or kept, strict or lenient); no fence-like line, no mark", () => {
  const random = generator(20261215);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const fenceLine = () => {
    const mark = pick(["`", "~"]).repeat(3 + Math.floor(random() * 3));
    const info = pick(["", "", "sh", "js x", "a`b"]);
    const box = pick(["", "", "- ", "1. ", "> ", "- > "]);
    return " ".repeat(Math.floor(random() * 6)) + box + mark + info;
  };
  const prose = ["Some prose", "- item", "1. step", "> quote", "key words", "run();"];
  const alphabet = [
    () => pick(prose),
    () => pick(prose),
    () => "",
    () => fenceLine(),
    () => fenceLine(),
    () => "```npm test``` runs the suite.",
  ];
  const mark = (row) => /^[\s>*+\d.)-]*(`{3}|~{3})/.test(row);
  let withFences = 0;
  for (let n = 0; n < 3000; n++) {
    const count = 1 + Math.floor(random() * 9);
    const rows = Array.from({ length: count }, (_, i) => pick(alphabet)() + " ".repeat(i + 1));
    const text = rows.join("\n");
    const strict = referenceMarks(rows, true);
    const lenient = referenceMarks(rows, false);
    const keptStrict = referenceMarks(rows, true, true);
    const keptLenient = referenceMarks(rows, false, true);
    for (const [i, row] of rows.entries()) {
      const got = suggestionInCode(text, s(row, "x"));
      if (strict[i] || lenient[i] || keptStrict[i] || keptLenient[i]) {
        assert.ok(got, `line ${i} of ${JSON.stringify(text)}`);
        withFences++;
      }
      if (!rows.some(mark)) {
        assert.ok(!got, `unmarked line ${i} of ${JSON.stringify(text)}`);
      }
    }
  }
  assert.ok(withFences > 500, `only ${withFences} marked lines were exercised`);
});
