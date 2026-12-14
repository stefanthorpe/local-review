const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const manifest = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"),
);
const { commands, menus } = manifest.contributes;

test("the first box button reads Add Comment and the later one Reply", () => {
  assert.equal(commands.find((c) => c.command === "localReview.add")?.title, "Add Comment");
  assert.equal(commands.find((c) => c.command === "localReview.reply")?.title, "Reply");
  const context = menus["comments/commentThread/context"];
  assert.equal(context.length, 2);
  assert.equal(
    context.find((m) => m.command === "localReview.add")?.when,
    "commentController == localReview && commentThreadIsEmpty",
  );
  assert.equal(
    context.find((m) => m.command === "localReview.reply")?.when,
    "commentController == localReview && !commentThreadIsEmpty",
  );
});

test("the add button is hidden from the command palette", () => {
  assert.deepEqual(
    menus.commandPalette.find((m) => m.command === "localReview.add"),
    { command: "localReview.add", when: "false" },
  );
});

const titleMenu = menus["comments/commentThread/title"];
const clause = (command) => titleMenu.find((m) => m.command === command)?.when;
// Evaluates the part of a when clause this extension uses against a thread's context value.
const shown = (command, contextValue) => {
  const when = clause(command);
  assert.ok(when, `${command} is on the thread title bar`);
  return when.split("&&").every((part) => {
    const term = part.trim();
    if (term === "commentController == localReview") {
      return true;
    }
    const match = /^commentThread =~ \/(.*)\/$/.exec(term);
    assert.ok(match, `unexpected term ${term}`);
    return new RegExp(match[1]).test(contextValue);
  });
};

test("Apply Suggestion and Show Suggestion Diff are commands with the right titles", () => {
  assert.equal(
    commands.find((c) => c.command === "localReview.applySuggestion")?.title,
    "Apply Suggestion",
  );
  assert.equal(
    commands.find((c) => c.command === "localReview.showSuggestionDiff")?.title,
    "Show Suggestion Diff",
  );
  for (const command of ["localReview.applySuggestion", "localReview.showSuggestionDiff"]) {
    assert.deepEqual(
      menus.commandPalette.find((m) => m.command === command),
      { command, when: "false" },
    );
  }
});

test("the suggestion buttons show only on an open thread that has a suggestion", () => {
  const plain = (status, id = "t_1") => `localReviewThread:${status}:${id}`;
  const withSuggestion = (status, id = "t_1") => `suggest-${plain(status, id)}`;
  for (const command of ["localReview.applySuggestion", "localReview.showSuggestionDiff"]) {
    assert.equal(shown(command, withSuggestion("open")), true, command);
    assert.equal(shown(command, withSuggestion("open", "t:fix:1")), true, command);
    assert.equal(shown(command, withSuggestion("resolved")), false, command);
    assert.equal(shown(command, plain("open")), false, command);
    assert.equal(shown(command, plain("resolved")), false, command);
    // An id that spells the marker or the state cannot switch a button on.
    assert.equal(shown(command, plain("open", "suggest-localReviewThread:open:x")), false, command);
    assert.equal(shown(command, plain("resolved", "localReviewThread:open")), false, command);
    assert.equal(
      shown(command, withSuggestion("resolved", "localReviewThread:open:x")),
      false,
      command,
    );
  }
});

test("delete, resolve and reopen still show for threads with and without a suggestion", () => {
  for (const marker of ["", "suggest-"]) {
    const open = `${marker}localReviewThread:open:t:aa:1`;
    const resolved = `${marker}localReviewThread:resolved:t:aa:1`;
    assert.equal(shown("localReview.deleteComment", open), true);
    assert.equal(shown("localReview.deleteComment", resolved), true);
    assert.equal(shown("localReview.resolve", open), true);
    assert.equal(shown("localReview.resolve", resolved), false);
    assert.equal(shown("localReview.reopen", resolved), true);
    assert.equal(shown("localReview.reopen", open), false);
  }
});
