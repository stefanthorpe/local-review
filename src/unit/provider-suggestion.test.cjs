const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { withProvider } = require("./provider-harness.cjs");

const TEXT = "alpha\nfoo\nmid\nfoo\nomega\n";

// Stores one thread on `line` (1-based) of sub/a and attaches `suggestion` to it by hand, as an
// agent would; returns the thread and the rendered comment thread.
const seed = (ctx, suggestion, line = 2, anchor = "foo", id = "t_s1") => {
  const { store, provider, editor, created } = ctx;
  const thread = store.addThread("sub/a", line, anchor, "rename this");
  const review = store.reviewPath("sub/a");
  const data = JSON.parse(fs.readFileSync(review, "utf8"));
  data.threads[0].id = id;
  if (suggestion) {
    data.threads[0].suggestion = suggestion;
  }
  fs.writeFileSync(review, JSON.stringify(data));
  provider.refreshForEditor(editor);
  return { id: thread && id, rendered: created.at(-1) };
};

test("a thread with a suggestion renders the diff after the first comment, body unchanged", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "bar\nbaz" });
      assert.equal(rendered.comments.length, 1);
      assert.equal(
        rendered.comments[0].body.value,
        "rename this\n\n```diff\n- foo\n+ bar\n+ baz\n```",
      );
      assert.equal(ctx.store.listForFile("sub/a")[0].comments[0].body, "rename this");
      assert.equal(rendered.contextValue, "suggest-localReviewThread:open:t_s1");
    },
    { text: TEXT },
  );
});

test("a thread without a suggestion renders exactly as before", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, undefined);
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

test("a suggestion whose before is not in the document is shown as stale", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "not here", after: "x" });
      const body = rendered.comments[0].body.value;
      assert.match(body, /^rename this\n\n```diff\n- not here\n\+ x\n```\n\n/);
      assert.match(body, /stale/i);
      assert.match(body, /cannot be applied/);
    },
    { text: TEXT },
  );
});

test("a suggestion that is present is not marked stale", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "foo", after: "x" });
      assert.doesNotMatch(rendered.comments[0].body.value, /stale/i);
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

test("Apply Suggestion can delete lines", async () => {
  await withProvider(
    async (ctx) => {
      const { rendered } = seed(ctx, { before: "mid", after: "" });
      await ctx.commands["localReview.applySuggestion"](rendered);
      assert.equal(ctx.document.text, "alpha\nfoo\n\nfoo\nomega\n");
    },
    { text: TEXT },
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
