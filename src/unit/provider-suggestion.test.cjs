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
