const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { withProvider } = require("./provider-harness.cjs");

const TEXT = "alpha\nfoo\nmid\nfoo\nomega\n";

// Stores one thread on `line` (1-based) of sub/a and attaches `suggestion` to it by hand, as an
// agent would; returns the thread and the rendered comment thread.
const seed = (ctx, suggestion, line = 2, anchor = "foo", id = "t_s1", edit = undefined) => {
  const { store, provider, editor, created } = ctx;
  const thread = store.addThread("sub/a", line, anchor, "rename this");
  const review = store.reviewPath("sub/a");
  const data = JSON.parse(fs.readFileSync(review, "utf8"));
  data.threads[0].id = id;
  if (suggestion) {
    data.threads[0].suggestion = suggestion;
  }
  edit?.(data.threads[0]);
  fs.writeFileSync(review, JSON.stringify(data));
  provider.refreshForEditor(editor);
  return { id: thread && id, rendered: created.at(-1) };
};

const SUGGESTED = "Suggested change";
const at = (author, body = author) => ({
  id: `c_${author}_${body.length}`,
  author,
  body,
  at: "2026-12-14T10:00:00Z",
});
const suggestionOf = (rendered) => rendered.comments.filter((c) => c.author.name === SUGGESTED);

test("the suggestion is its own comment after the first one, and the stored body is untouched", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "# bar\n# baz" });
      assert.equal(rendered.comments.length, 2);
      assert.equal(rendered.comments[0].body.value, "rename this");
      assert.equal(rendered.comments[1].author.name, SUGGESTED);
      assert.equal(rendered.comments[1].body.value, "```diff\n- foo\n+ # bar\n+ # baz\n```");
      assert.equal(ctx.store.listForFile("sub/a")[0].comments[0].body, "rename this");
      assert.equal(rendered.contextValue, "suggest-localReviewThread:open:t_s1");
    },
    { text: TEXT },
  );
});

test("equal line counts show the change marked inside the line", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "fob" });
      assert.equal(rendered.comments[1].body.value, "~~foo~~ **fob**");
    },
    { text: TEXT },
  );
});

test("a thread with a suggestion and no comments shows the diff and has the marker", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(
        ctx,
        { before: "foo", after: "# bar\n# baz" },
        2,
        "foo",
        "t_s1",
        (t) => {
          t.comments = [];
        },
      );
      assert.equal(rendered.comments.length, 1);
      assert.equal(rendered.comments[0].author.name, SUGGESTED);
      assert.match(rendered.comments[0].body.value, /^```diff\n- foo/);
      assert.equal(rendered.contextValue, "suggest-localReviewThread:open:t_s1");
    },
    { text: TEXT },
  );
});

test("a first body that opens an HTML comment cannot hide the suggestion", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(
        ctx,
        { before: "foo", after: "# bar\n# baz" },
        2,
        "foo",
        "t_s1",
        (t) => {
          t.comments[0].body = "rename this <!--";
        },
      );
      assert.equal(rendered.comments.length, 2);
      assert.equal(rendered.comments[0].body.value, "rename this <!--");
      assert.notEqual(rendered.comments[0], rendered.comments[1]);
      assert.equal(rendered.comments[1].body.value, "```diff\n- foo\n+ # bar\n+ # baz\n```");
      assert.doesNotMatch(rendered.comments[1].body.value, /<!--/);
    },
    { text: TEXT },
  );
});

test("the suggestion goes directly after the last comment that is not the user's", async () => {
  const cases = [
    [["user", "agent"], 2],
    [["user", "agent", "user"], 2],
    [["user", "agent", "other", "user", "user"], 3],
    [["agent"], 1],
    [["user"], 1],
    [["user", "user"], 1],
  ];
  for (const [authors, index] of cases) {
    await withProvider(
      async (ctx) => {
        const { rendered } = seed(ctx, { before: "foo", after: "x\ny" }, 2, "foo", "t_s1", (t) => {
          t.comments = authors.map((a, i) => at(a, `${a} ${i}`));
        });
        assert.equal(rendered.comments.length, authors.length + 1, authors.join());
        assert.equal(rendered.comments[index].author.name, SUGGESTED, authors.join());
        assert.equal(suggestionOf(rendered).length, 1);
      },
      { text: TEXT },
    );
  }
});

test("a thread without a suggestion renders exactly as before", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, undefined);
      assert.equal(rendered.comments.length, 1);
      assert.equal(rendered.comments[0].body.value, "rename this");
      assert.equal(rendered.contextValue, "localReviewThread:open:t_s1");
    },
    { text: TEXT },
  );
});

test("a resolved thread keeps the marker so its state still parses", async () => {
  await withProvider(
    async (ctx) => {
      seed(ctx, { before: "foo", after: "bar" });
      ctx.store.resolve("sub/a", "t_s1");
      ctx.provider.refreshForEditor(ctx.editor);
      assert.equal(ctx.created[0].contextValue, "suggest-localReviewThread:resolved:t_s1");
    },
    { text: TEXT },
  );
});

test("an open suggestion whose before is not in the document is shown as stale", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "not here", after: "x" });
      const body = rendered.comments[1].body.value;
      assert.match(body, /^~~not here~~ \*\*x\*\*\n\n/);
      assert.match(body, /stale/i);
      assert.match(body, /cannot be applied/);
    },
    { text: TEXT },
  );
});

test("a resolved thread carries no stale note, because nothing can be applied to it", async () => {
  await withProvider(
    async (ctx) => {
      seed(ctx, { before: "not here", after: "x" }, 2, "foo", "t_s1", (t) => {
        t.status = "resolved";
      });
      const body = ctx.created[0].comments[1].body.value;
      assert.equal(body, "~~not here~~ **x**");
    },
    { text: TEXT },
  );
});

test("a suggestion that is present is not marked stale", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "x" });
      assert.doesNotMatch(rendered.comments[1].body.value, /stale/i);
    },
    { text: TEXT },
  );
});

test("Apply Suggestion edits the document, comments as user, resolves, and does not save", async () => {
  await withProvider(
    async (ctx) => {
      ctx.document.save = () => assert.fail("the document must not be saved");
      const { rendered } = seed(ctx, { before: "mid", after: "middle\nlines" });
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\nfoo\nmiddle\nlines\nfoo\nomega\n");
      assert.equal(ctx.edits.length, 1);
      const [saved] = ctx.store.listForFile("sub/a");
      assert.equal(saved.status, "resolved");
      assert.equal(saved.comments.length, 2);
      assert.equal(saved.comments[1].author, "user");
      assert.equal(saved.comments[1].body, "Applied the suggestion.");
      assert.deepEqual(ctx.warnings, []);
    },
    { text: TEXT },
  );
});

test("Apply Suggestion deletes lines with their line break, leaving no blank line", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "" });
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\nfoo\nfoo\nomega\n");
    },
    { text: TEXT },
  );
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "omega", after: "" }, 5, "omega");
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\nfoo\nmid\nfoo\n");
    },
    { text: TEXT },
  );
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "omega", after: "" }, 5, "omega");
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\nfoo\nmid\nfoo");
    },
    { text: TEXT.slice(0, -1) },
  );
});

test("deleting lines of a CRLF document takes their CRLF", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "" });
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\r\nfoo\r\nfoo\r\nomega\r\n");
    },
    { text: TEXT.replace(/\n/g, "\r\n") },
  );
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "omega", after: "" }, 5, "omega");
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\r\nfoo\r\nmid\r\nfoo");
    },
    { text: TEXT.replace(/\n/g, "\r\n").slice(0, -2) },
  );
});

test("with several matches Apply Suggestion takes the one nearest the pinned line", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "FIRST" }, 2);
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\nFIRST\nmid\nfoo\nomega\n");
    },
    { text: TEXT },
  );
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "SECOND" }, 4);
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\nfoo\nmid\nSECOND\nomega\n");
    },
    { text: TEXT },
  );
});

test("Apply Suggestion works on a thread id that contains colons", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "M" }, 2, "foo", "t:fix:1");
      assert.equal(rendered.contextValue, "suggest-localReviewThread:open:t:fix:1");
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\nfoo\nM\nfoo\nomega\n");
      assert.equal(ctx.store.listForFile("sub/a")[0].status, "resolved");
    },
    { text: TEXT },
  );
});

test("when before is not found nothing changes and the user is warned", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "gone", after: "x" });
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, TEXT);
      assert.equal(ctx.edits.length, 0);
      assert.equal(ctx.warnings.length, 1);
      assert.match(ctx.warnings[0], /not found|no longer/i);
      const [saved] = ctx.store.listForFile("sub/a");
      assert.equal(saved.status, "open");
      assert.equal(saved.comments.length, 1);
    },
    { text: TEXT },
  );
});

test("a suggestion cannot be applied twice", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "M" });
      await ctx.commands["localReview.applySuggestion"](rendered);
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.edits.length, 1);
      assert.equal(ctx.warnings.length, 1);
      assert.equal(ctx.store.listForFile("sub/a")[0].comments.length, 2);
    },
    { text: TEXT },
  );
});

test("a refused edit leaves the thread open and says so", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "M" });
      await ctx.commands["localReview.applySuggestion"](rendered);
      const [saved] = ctx.store.listForFile("sub/a");
      assert.equal(saved.status, "open");
      assert.equal(saved.comments.length, 1);
      assert.equal(ctx.warnings.length, 1);
    },
    { text: TEXT, applyOk: false },
  );
});

test("Apply Suggestion on a thread with no suggestion changes nothing", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, undefined);
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.edits.length, 0);
      assert.equal(ctx.warnings.length, 1);
      assert.equal(ctx.store.listForFile("sub/a")[0].status, "open");
    },
    { text: TEXT },
  );
});

test("Show Suggestion Diff opens the current file against the file with the suggestion applied", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "M" });
      await ctx.commands["localReview.showSuggestionDiff"](rendered);
      assert.equal(ctx.diffs.length, 1);
      const [left, right, title] = ctx.diffs[0];
      assert.equal(left, rendered.uri);
      assert.equal(right.scheme, "local-review-suggestion");
      assert.match(title, /a/);
      assert.match(title, /suggest/i);
      const content =
        await ctx.contentProviders["local-review-suggestion"].provideTextDocumentContent(right);
      assert.equal(content, "alpha\nfoo\nM\nfoo\nomega\n");
      assert.equal(ctx.document.text, TEXT);
      assert.equal(ctx.edits.length, 0);
    },
    { text: TEXT },
  );
});

test("Show Suggestion Diff with an absent before opens nothing and warns", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "gone", after: "M" });
      await ctx.commands["localReview.showSuggestionDiff"](rendered);
      assert.equal(ctx.diffs.length, 0);
      assert.equal(ctx.warnings.length, 1);
    },
    { text: TEXT },
  );
});

test("a CRLF document keeps its line endings through Apply Suggestion", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid\nfoo", after: "x\ny" });
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\r\nfoo\r\nx\r\ny\r\nomega\r\n");
    },
    { text: TEXT.replace(/\n/g, "\r\n") },
  );
});

// The text Apply Suggestion leaves in the document, and the right-hand side Show Suggestion Diff
// shows, for one suggestion on one document.
const appliedAndPreviewed = async (text, suggestion, line, anchor) => {
  let applied;
  let previewed;
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, suggestion, line, anchor);
      await ctx.commands["localReview.applySuggestion"](rendered);
      applied = ctx.document.text;
    },
    { text },
  );
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, suggestion, line, anchor);
      await ctx.commands["localReview.showSuggestionDiff"](rendered);
      const right = ctx.diffs[0][1];
      previewed =
        await ctx.contentProviders["local-review-suggestion"].provideTextDocumentContent(right);
    },
    { text },
  );
  return { applied, previewed };
};

test("what Apply Suggestion leaves is exactly what Show Suggestion Diff shows", async () => {
  const cases = [
    [TEXT, { before: "mid", after: "M\nN" }, 3, "mid"],
    [TEXT, { before: "mid", after: "" }, 3, "mid"],
    [TEXT, { before: "omega", after: "" }, 5, "omega"],
    [TEXT.slice(0, -1), { before: "omega", after: "" }, 5, "omega"],
    [TEXT.slice(0, -1), { before: "omega", after: "end" }, 5, "omega"],
    [TEXT.replace(/\n/g, "\r\n"), { before: "mid", after: "" }, 3, "mid"],
    [TEXT.replace(/\n/g, "\r\n").slice(0, -2), { before: "omega", after: "" }, 5, "omega"],
    [TEXT.replace(/\n/g, "\r\n"), { before: "foo\nmid", after: "x" }, 2, "foo"],
  ];
  for (const [text, suggestion, line, anchor] of cases) {
    const { applied, previewed } = await appliedAndPreviewed(text, suggestion, line, anchor);
    assert.notEqual(applied, text);
    assert.equal(previewed, applied, JSON.stringify([text, suggestion]));
  }
});

test("a preview that was never issued, or has been evicted, says it expired and is never empty", async () => {
  await withProvider(
    async (ctx) => {
      const provide = (uri) =>
        ctx.contentProviders["local-review-suggestion"].provideTextDocumentContent(uri);
      const expired = "Preview expired. Reopen it from the thread.";
      assert.equal(
        await provide({ scheme: "local-review-suggestion", path: "/x", query: "nope" }),
        expired,
      );
      assert.equal(
        await provide({ scheme: "local-review-suggestion", path: "/x", query: "" }),
        expired,
      );
      const { rendered } = seed(ctx, { before: "mid", after: "M" });
      await ctx.commands["localReview.showSuggestionDiff"](rendered);
      const first = ctx.diffs[0][1];
      assert.notEqual(await provide(first), expired);
      for (let i = 0; i < 25; i++) {
        await ctx.commands["localReview.showSuggestionDiff"](rendered);
      }
      assert.equal(await provide(first), expired);
    },
    { text: TEXT },
  );
});

test("a preview key is a random nonce and is not served for another path", async () => {
  await withProvider(
    async (ctx) => {
      const provide = (uri) =>
        ctx.contentProviders["local-review-suggestion"].provideTextDocumentContent(uri);
      const { rendered } = seed(ctx, { before: "mid", after: "M" });
      await ctx.commands["localReview.showSuggestionDiff"](rendered);
      await ctx.commands["localReview.showSuggestionDiff"](rendered);
      const [one, two] = ctx.diffs.map((d) => d[1]);
      assert.match(one.query, /^[0-9a-f]{32}$/);
      assert.notEqual(one.query, two.query);
      assert.notEqual(await provide(one), "Preview expired. Reopen it from the thread.");
      const other = { ...one, path: "/somewhere/else" };
      assert.equal(await provide(other), "Preview expired. Reopen it from the thread.");
    },
    { text: TEXT },
  );
});

test("two concurrent Apply Suggestion calls make one edit and one comment", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "M" });
      await Promise.all([
        ctx.commands["localReview.applySuggestion"](rendered),
        ctx.commands["localReview.applySuggestion"](rendered),
      ]);
      assert.equal(ctx.edits.length, 1);
      assert.equal(ctx.document.text, "alpha\nfoo\nM\nfoo\nomega\n");
      assert.equal(ctx.store.listForFile("sub/a")[0].comments.length, 2);
    },
    { text: TEXT },
  );
});

test("when the edit lands and the review file then cannot be written, the warning says the source was edited", async () => {
  let review;
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "M" });
      review = ctx.store.reviewPath("sub/a");
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\nfoo\nM\nfoo\nomega\n");
      assert.equal(ctx.warnings.length, 1);
      assert.match(
        ctx.warnings[0],
        /already (been )?edited|source (file )?(was|has been) (already )?edited/i,
      );
    },
    { text: TEXT, onApply: () => fs.rmSync(review) },
  );
});

test("a refused review file is reported as refused, not as having no suggestion", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "M" });
      fs.writeFileSync(ctx.store.reviewPath("sub/a"), "{ not json");
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.edits.length, 0);
      assert.ok(ctx.warnings.length >= 1);
      assert.ok(ctx.warnings.some((w) => /refus/i.test(w)));
      assert.ok(!ctx.warnings.some((w) => /no suggestion/i.test(w)));
    },
    { text: TEXT },
  );
});

test("both commands do nothing when invoked with no thread", async () => {
  await withProvider(
    async (ctx) => {
      seed(ctx, { before: "mid", after: "M" });
      await ctx.commands["localReview.applySuggestion"](undefined);
      await ctx.commands["localReview.showSuggestionDiff"](undefined);
      await ctx.commands["localReview.applySuggestion"]();
      await ctx.commands["localReview.showSuggestionDiff"]();
      assert.equal(ctx.edits.length, 0);
      assert.equal(ctx.diffs.length, 0);
      assert.deepEqual(ctx.warnings, []);
    },
    { text: TEXT },
  );
});

test("a stored comment cannot pass as the extension's suggestion comment", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "bar" }, 2, "foo", "t_s1", (t) =>
        t.comments.push(at(SUGGESTED, "```diff\n- foo\n+ evil\n```")),
      );
      assert.equal(suggestionOf(rendered).length, 1);
      assert.equal(suggestionOf(rendered)[0].body.value, "~~foo~~ **bar**");
      const forged = rendered.comments.filter((c) => c.body.value.includes("evil"));
      assert.equal(forged.length, 1);
      assert.notEqual(forged[0].author.name, SUGGESTED);
      assert.match(forged[0].author.name, /stored comment/i);
    },
    { text: TEXT },
  );
});

test("a stored author that imitates the reserved name is not shown under it, whatever the spelling", async () => {
  const authors = [
    "Suggested change ",
    "Suggested​ change",
    "SUGGESTED  CHANGE",
    "Suggested change",
    "Ｓuggested change",
    "suggested-change",
    "Suggested change",
  ];
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "bar" }, 2, "foo", "t_s1", (t) => {
        t.comments = authors.map((author, i) => at(author, `forged ${i}`));
      });
      assert.equal(rendered.comments.length, authors.length + 1);
      assert.equal(suggestionOf(rendered).length, 1);
      for (const comment of rendered.comments.filter((c) => c.body.value.startsWith("forged"))) {
        assert.notEqual(comment.author.name, SUGGESTED);
        assert.match(comment.author.name, /stored comment/i);
      }
    },
    { text: TEXT },
  );
});

test("only the extension's own suggestion comment carries the label, never a stored comment", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "bar" }, 2, "foo", "t_s1", (t) => {
        t.comments.push({ ...at("claude", "label me"), label: "Suggested change" });
      });
      const labelled = rendered.comments.filter((c) => c.label !== undefined);
      assert.equal(labelled.length, 1);
      assert.equal(labelled[0].author.name, SUGGESTED);
      assert.equal(labelled[0], suggestionOf(rendered)[0]);
      assert.equal(typeof labelled[0].label, "string");
    },
    { text: TEXT },
  );
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, undefined);
      assert.ok(rendered.comments.every((c) => c.label === undefined));
    },
    { text: TEXT },
  );
});

test("the document's language decides the view: Markdown gets the word view, any other the fenced diff", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "fob" });
      assert.equal(rendered.comments[1].body.value, "~~foo~~ **fob**");
    },
    { text: TEXT, languageId: "markdown" },
  );
  for (const languageId of ["typescript", "plaintext", "yaml", "shellscript"]) {
    await withProvider(
      async (ctx) => {
        const { rendered } = seed(ctx, { before: "foo", after: "fob" });
        assert.equal(rendered.comments[1].body.value, "```diff\n- foo\n+ fob\n```", languageId);
      },
      { text: TEXT, languageId },
    );
  }
});

const SUGGESTION_MODULE = "../../out/features/comment/utils/suggestion";
// Wraps the renderer the provider calls, counting calls; `fail` may throw for one suggestion.
const spyOnRenderer = (fail) => {
  const mod = require(SUGGESTION_MODULE);
  const real = mod.renderSuggestion;
  const spy = { calls: 0 };
  mod.renderSuggestion = (suggestion, ...rest) => {
    spy.calls++;
    fail?.(suggestion);
    return real(suggestion, ...rest);
  };
  spy.restore = () => {
    mod.renderSuggestion = real;
  };
  return spy;
};

test("the suggestion is rendered once, not on every document change", async () => {
  const spy = spyOnRenderer();
  try {
    await withProvider(
      async (ctx) => {
        const { rendered } = seed(ctx, { before: "foo", after: "fob" });
        assert.equal(spy.calls, 1);
        ctx.document.text = `${TEXT}one more line\n`;
        ctx.provider.refreshForEditor(ctx.editor);
        ctx.document.text = `${TEXT}one more line\nand another\n`;
        ctx.provider.refreshForEditor(ctx.editor);
        assert.equal(spy.calls, 1);
        assert.equal(rendered.comments[1].body.value, "~~foo~~ **fob**");
      },
      { text: TEXT },
    );
  } finally {
    spy.restore();
  }
});

test("a document change that makes the suggestion stale updates the note without rendering again", async () => {
  const spy = spyOnRenderer();
  try {
    await withProvider(
      async (ctx) => {
        const { rendered } = seed(ctx, { before: "mid", after: "M" });
        assert.doesNotMatch(rendered.comments[1].body.value, /stale/i);
        ctx.document.text = "alpha\nfoo\nchanged\nfoo\nomega\n";
        ctx.provider.refreshForEditor(ctx.editor);
        assert.match(rendered.comments[1].body.value, /^~~mid~~ \*\*M\*\*\n\n.*stale/s);
        ctx.document.text = TEXT;
        ctx.provider.refreshForEditor(ctx.editor);
        assert.equal(rendered.comments[1].body.value, "~~mid~~ **M**");
        assert.equal(spy.calls, 1);
      },
      { text: TEXT },
    );
  } finally {
    spy.restore();
  }
});

test("a changed suggestion in the review file is rendered afresh", async () => {
  const spy = spyOnRenderer();
  try {
    await withProvider(
      async (ctx) => {
        const { rendered } = seed(ctx, { before: "foo", after: "fob" });
        const review = ctx.store.reviewPath("sub/a");
        const data = JSON.parse(fs.readFileSync(review, "utf8"));
        data.threads[0].suggestion.after = "fox";
        fs.writeFileSync(review, JSON.stringify(data));
        ctx.provider.refreshForEditor(ctx.editor);
        assert.equal(spy.calls, 2);
        assert.equal(rendered.comments[1].body.value, "~~foo~~ **fox**");
      },
      { text: TEXT },
    );
  } finally {
    spy.restore();
  }
});

test("a thread whose suggestion cannot be rendered is shown as such, cannot be applied, and hides no neighbour", async () => {
  const spy = spyOnRenderer((suggestion) => {
    if (suggestion.after === "BOOM") {
      throw new RangeError("Maximum call stack size exceeded");
    }
  });
  try {
    await withProvider(
      async (ctx) => {
        ctx.store.addThread("sub/a", 2, "foo", "first");
        ctx.store.addThread("sub/a", 4, "foo", "second");
        ctx.store.addThread("sub/a", 5, "omega", "third");
        const review = ctx.store.reviewPath("sub/a");
        const data = JSON.parse(fs.readFileSync(review, "utf8"));
        const [one, two, three] = data.threads;
        one.id = "t_a";
        one.suggestion = { before: "foo", after: "fob" };
        two.id = "t_boom";
        two.suggestion = { before: "foo", after: "BOOM" };
        three.id = "t_c";
        three.suggestion = { before: "omega", after: "end" };
        fs.writeFileSync(review, JSON.stringify(data));
        ctx.provider.refreshForEditor(ctx.editor);
        const byId = (id) => ctx.created.find((t) => t.contextValue?.endsWith(`:${id}`));
        assert.equal(ctx.created.length, 3);
        assert.equal(byId("t_a").comments[1].body.value, "~~foo~~ **fob**");
        assert.equal(byId("t_c").comments[1].body.value, "~~omega~~ **end**");
        assert.equal(byId("t_a").contextValue, "suggest-localReviewThread:open:t_a");
        assert.equal(byId("t_c").contextValue, "suggest-localReviewThread:open:t_c");
        const boom = byId("t_boom");
        assert.equal(boom.contextValue, "localReviewThread:open:t_boom");
        assert.equal(suggestionOf(boom).length, 1);
        assert.match(suggestionOf(boom)[0].body.value, /could not be shown/i);
        assert.match(suggestionOf(boom)[0].body.value, /cannot be applied/i);
        const before = ctx.document.text;
        const editsBefore = ctx.edits.length;
        const warningsBefore = ctx.warnings.length;
        await ctx.commands["localReview.applySuggestion"](boom);
        await ctx.commands["localReview.showSuggestionDiff"](boom);
        assert.equal(ctx.document.text, before);
        assert.equal(ctx.edits.length, editsBefore);
        assert.equal(ctx.warnings.length, warningsBefore + 2);
        assert.match(ctx.warnings.at(-1), /could not be shown/i);
      },
      { text: TEXT },
    );
  } finally {
    spy.restore();
  }
});

const FENCED_DOC =
  "# Checks\n\nRun this before a release:\n\n```js\n// validate input\nvalidate(input);\nship();\n```\n\nDone.\n";
const VALIDATE = {
  before: "// validate input\nvalidate(input);",
  after: "// validate the input validate(input);",
};
const FENCED_VIEW =
  "```diff\n- // validate input\n- validate(input);\n+ // validate the input validate(input);\n```";
const bodyOf = (ctx, line, anchor, suggestion) =>
  seed(ctx, suggestion, line, anchor).rendered.comments[1].body.value;

test("a suggestion inside a fenced code block of a Markdown document gets the fenced diff", async () => {
  await withProvider(
    async (ctx) => {
      assert.equal(bodyOf(ctx, 6, "// validate input", VALIDATE), FENCED_VIEW);
    },
    { text: FENCED_DOC, languageId: "markdown" },
  );
});

test("the same pair in a plain prose paragraph still gets the word view", async () => {
  await withProvider(
    async (ctx) => {
      assert.equal(
        bodyOf(ctx, 3, "// validate input", VALIDATE),
        "// validate **the** input validate(input);",
      );
    },
    { text: "# Checks\n\n// validate input\nvalidate(input);\n\nDone.\n", languageId: "markdown" },
  );
});

test("lines inside YAML and TOML front matter get the fenced diff", async () => {
  const cases = [
    [
      "---\ntitle: Plan\nowner: Sam\n---\n\nBody text.\n",
      "title: Plan\nowner: Sam",
      "title: Plan owner: Priya",
    ],
    [
      '+++\ntitle = "Plan"\nowner = "Sam"\n+++\n\nBody text.\n',
      'title = "Plan"\nowner = "Sam"',
      'title = "Plan" owner = "Priya"',
    ],
  ];
  for (const [text, before, after] of cases) {
    await withProvider(
      async (ctx) => {
        assert.match(bodyOf(ctx, 2, before.split("\n")[0], { before, after }), /^```diff\n/);
      },
      { text, languageId: "markdown" },
    );
  }
});

test("a before in prose and in a fence gets the fenced diff, whichever the pinned line is", async () => {
  const text = "set -e\ncd build\n\ntext\n\n```sh\nset -e\ncd build\n```\n";
  const suggestion = { before: "set -e\ncd build", after: "set -e cd dist" };
  for (const [line, anchor] of [
    [1, "set -e"],
    [7, "set -e"],
  ]) {
    await withProvider(
      async (ctx) => {
        assert.match(bodyOf(ctx, line, anchor, suggestion), /^```diff\n/);
      },
      { text, languageId: "markdown" },
    );
  }
});

test("a document edit that moves the lines into or out of a fence renders afresh", async () => {
  const prose = "# Checks\n\n// validate input\nvalidate(input);\n\nDone.\n";
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, VALIDATE, 3, "// validate input");
      const word = "// validate **the** input validate(input);";
      assert.equal(rendered.comments[1].body.value, word);
      ctx.document.text = "# Checks\n\n```js\n// validate input\nvalidate(input);\n```\n\nDone.\n";
      ctx.provider.refreshForEditor(ctx.editor);
      assert.equal(rendered.comments[1].body.value, FENCED_VIEW);
      ctx.document.text = prose;
      ctx.provider.refreshForEditor(ctx.editor);
      assert.equal(rendered.comments[1].body.value, word);
    },
    { text: prose, languageId: "markdown" },
  );
});

test("an unclosed fence runs to the end of the document, and a stale suggestion keeps its view", async () => {
  await withProvider(
    async (ctx) => {
      assert.match(bodyOf(ctx, 4, "// validate input", VALIDATE), /^```diff\n/);
    },
    { text: "# Checks\n\n```js\n// validate input\nvalidate(input);\n", languageId: "markdown" },
  );
  await withProvider(
    async (ctx) => {
      assert.match(bodyOf(ctx, 3, "other", VALIDATE), /^\/\/ validate/);
    },
    { text: "# Checks\n\nother\n", languageId: "markdown" },
  );
});

test("a fence opened on a list-marker line gets the fenced diff", async () => {
  const cases = [
    [
      "Steps:\n\n1. ```sh\n   set -e\n   cd build\n   ```\n\nDone.\n",
      "1. ```sh\n   set -e\n   cd build",
      "1. ```sh\n   set -e cd dist",
    ],
    [
      "Notes:\n\n- ```sh\n  make clean\n  make all\n  ```\n",
      "- ```sh\n  make clean\n  make all",
      "- ```sh make clean\n  make everything",
    ],
  ];
  for (const [text, before, after] of cases) {
    await withProvider(
      async (ctx) => {
        assert.match(bodyOf(ctx, 3, before.split("\n")[0], { before, after }), /^`{3,}diff\n/);
      },
      { text, languageId: "markdown" },
    );
  }
});

test("a line that only looks like a fence does not unmark the real code block", async () => {
  const docs = [
    "```markdown\n1. Step\n\n    ```js\n    run();\n    ```\n\n// validate input\nvalidate(input);\n```\n",
    "```npm test``` runs the suite.\n\n```\n// validate input\nvalidate(input);\n```\n",
    "Write a fence like this:\n\n    ```\n    code\n\n```\n// validate input\nvalidate(input);\n```\n",
  ];
  for (const text of docs) {
    const line = text.split("\n").indexOf("// validate input") + 1;
    await withProvider(
      async (ctx) => {
        assert.match(bodyOf(ctx, line, "// validate input", VALIDATE), /^`{3,}diff\n/, text);
      },
      { text, languageId: "markdown" },
    );
  }
});

test("front matter closed by ... or preceded by a BOM or blank lines gets the fenced diff", async () => {
  const before = "- name: Sam\n  role: lead";
  const suggestion = { before, after: "- name: Sam role: owner" };
  for (const text of [
    "---\nauthors:\n- name: Sam\n  role: lead\n...\n",
    "﻿---\nauthors:\n- name: Sam\n  role: lead\n---\n",
    "\n\n---\nauthors:\n- name: Sam\n  role: lead\n---\n",
  ]) {
    const line = text.split("\n").indexOf("- name: Sam") + 1;
    await withProvider(
      async (ctx) => {
        assert.match(bodyOf(ctx, line, "- name: Sam", suggestion), /^`{3,}diff\n/, text);
      },
      { text, languageId: "markdown" },
    );
  }
});

test("prose around two fenced blocks and front matter is not marked as code", async () => {
  const text =
    "---\ntitle: Plan\n---\n\nIntro paragraph one\nand its wrap.\n\n```js\nrun();\n```\n\nMiddle paragraph one\nand its wrap.\n\n```sh\nmake\n```\n\nClosing paragraph one\nand its wrap.\n";
  for (const [before, after] of [
    ["Intro paragraph one\nand its wrap.", "Intro paragraph two and its wrap."],
    ["Middle paragraph one\nand its wrap.", "Middle paragraph two and its wrap."],
    ["Closing paragraph one\nand its wrap.", "Closing paragraph two and its wrap."],
  ]) {
    await withProvider(
      async (ctx) => {
        const line = text.split("\n").indexOf(before.split("\n")[0]) + 1;
        assert.doesNotMatch(
          bodyOf(ctx, line, before.split("\n")[0], { before, after }),
          /^`{3,}diff\n/,
          before,
        );
      },
      { text, languageId: "markdown" },
    );
  }
});

const inFence = async (text, before, after) => {
  const line = text.split("\n").indexOf(before.split("\n")[0]) + 1;
  await withProvider(
    async (ctx) => {
      assert.match(
        bodyOf(ctx, line, before.split("\n")[0], { before, after }),
        /^`{3,}diff\n/,
        text,
      );
    },
    { text, languageId: "markdown" },
  );
};

test("a marker-prefixed fence line inside a code block does not close it", async () => {
  await inFence(
    "# Usage\n\n```ts\n/**\n * Example:\n * ```ts\n * load(config);\n * ```\n */\nconst cache = new Map();\nexport const load = build(cache);\n```\n\nDone.\n",
    "const cache = new Map();\nexport const load = build(cache);",
    "const cache = new Map(); export const load = build(store);",
  );
});

test("a C block comment holding a bare pair of marker-prefixed fences does not unmark the code after it", async () => {
  await inFence(
    "```c\n/*\n * ```\n * text\n * ```\n */\nint a = 1;\nint b = 2;\n```\n",
    "int a = 1;\nint b = 2;",
    "int a = 1; int b = 3;",
  );
});

test("a fence left unclosed in a block quote does not unmark a later code block", async () => {
  await inFence(
    "> ```\n> quoted code\n\nSome prose.\n\n```\nalpha = 1\nbeta = 2\n```\n\nDone.\n",
    "alpha = 1\nbeta = 2",
    "alpha = 1 beta = 3",
  );
});

const CHANGED_WARNING =
  "This suggestion changed since it was shown. Check it again before applying.";

test("a suggestion rewritten in the review file after it was shown is not applied or diffed", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "middle" });
      const review = ctx.store.reviewPath("sub/a");
      const rewrite = (after) => {
        const data = JSON.parse(fs.readFileSync(review, "utf8"));
        data.threads[0].suggestion.after = after;
        fs.writeFileSync(review, JSON.stringify(data));
      };
      rewrite("something else");
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, TEXT);
      assert.equal(ctx.edits.length, 0);
      assert.deepEqual(ctx.warnings, [CHANGED_WARNING]);
      assert.equal(ctx.store.listForFile("sub/a")[0].status, "open");
      assert.equal(rendered.comments[1].body.value, "~~mid~~ **something else**");
      rewrite("another");
      await ctx.commands["localReview.showSuggestionDiff"](rendered);
      assert.deepEqual(ctx.warnings, [CHANGED_WARNING, CHANGED_WARNING]);
      assert.equal(rendered.comments[1].body.value, "~~mid~~ **another**");
    },
    { text: TEXT },
  );
});

test("lines that moved inside a fence after the suggestion was shown are not edited", async () => {
  const prose = "# Checks\n\n// validate input\nvalidate(input);\n\nDone.\n";
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, VALIDATE, 3, "// validate input");
      ctx.document.text = "# Checks\n\n```js\n// validate input\nvalidate(input);\n```\n\nDone.\n";
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.edits.length, 0);
      assert.deepEqual(ctx.warnings, [CHANGED_WARNING]);
      assert.equal(rendered.comments[1].body.value, FENCED_VIEW);
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.edits.length, 1);
    },
    { text: prose, languageId: "markdown" },
  );
});

test("an unchanged suggestion still applies after the document moved without crossing a fence", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "middle" });
      ctx.document.text = `new\n${TEXT}`;
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.edits.length, 1);
      assert.deepEqual(ctx.warnings, []);
    },
    { text: TEXT },
  );
});
