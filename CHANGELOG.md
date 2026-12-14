# Change Log

All notable changes to this extension are listed here.

## [0.2.0]

- A thread can carry a suggested change (`suggestion` with `before` and `after`). It shows as its own comment, after the agent's latest reply, so no comment text can hide it.
- In a Markdown document a suggestion shows the changed words in place across the whole suggestion, old words struck out and new words in bold. Re-wrapping a paragraph marks nothing, so only the words that changed are marked; list items, table rows, headings and quotes keep their own lines. Every other file gets a plain diff block, and so does a Markdown suggestion that changes anything but a soft wrap (tabs, runs of spaces, trailing spaces, hard breaks, indentation, line endings, front matter, HTML, code), adds or removes blocks, or deletes lines; the diff block shows shared leading and trailing lines as context. A heavily rewritten sentence reads as one struck-out and one bold span. Document text is shown literally and never becomes a link.
- **Apply Suggestion** on an open thread edits the file (left unsaved), adds an "Applied the suggestion." comment and resolves the thread. Deleting lines takes their line break. If the text has changed it warns and changes nothing. A second click while the first is running does nothing, and if the review file cannot be updated after the edit, the warning says the source was already edited.
- **Show Suggestion Diff** opens the file next to the file with the suggestion applied, exactly what Apply would leave. A preview that has expired says so instead of showing an empty file.
- A suggestion whose text is no longer in the file is marked stale while the thread is open.
- A stored comment cannot pass as the extension's suggestion comment: the real one carries a label no stored comment has, and a stored author whose name reads as the reserved one (ignoring case, spacing, invisible characters and lookalike forms) is shown under a name that marks it as stored.
- Code blocks and front matter inside a Markdown document get the plain diff block, wherever the suggestion's lines occur in the document, so a line join inside code is never hidden. Apply Suggestion and Show Suggestion Diff refuse a thread whose suggestion could not be shown.
- Code detection marks the union of several readings of the fences and errs towards the plain diff block; it is not a Markdown parser, some shapes are still misread (for example a fence left unclosed inside a list item), and Show Suggestion Diff always shows the true change. A fence opened on a list-marker or block-quote line counts, a line that only looks like a fence no longer unmarks a real code block, and front matter closed by `...` or after a byte-order mark or blank lines counts.
- Apply Suggestion and Show Suggestion Diff act only on what was shown: if the review file's suggestion, or the document's code classification, differs from what was last rendered for the thread, nothing is edited, the thread is refreshed and a warning says to check it again.
- The suggestion is rendered once per thread, not on every keystroke, and one suggestion that cannot be rendered is shown as such (without Apply) instead of hiding the file's other threads.
- Agent guide v9 explains how an agent creates a thread with a suggestion, that a thread resolved without the applied comment was declined, and that the source edit stays in the editor until saved. It also tells agents to send only the changed whole lines and that they may re-wrap a paragraph, and that the word view is for Markdown documents while other files get the plain diff block. A malformed suggestion, a `before` that ends in a newline, or an `after` equal to `before` (line endings alone do not count), refuses the review file like any other schema error.

## [0.1.2]

- Add a comment by typing in place: `Ctrl+Shift+C` (or the editor menu) opens a box under the line and puts the cursor in it, instead of an input at the top of the window. Press `Ctrl+Enter` (`Cmd+Enter` on macOS) or click **Add Comment** to save; `Escape` hides the box and keeps what you typed.
- On a line that already has a comment, the shortcut opens that thread instead of closing it; click in its reply box to answer.
- After you save, the cursor is back in the file.
- The gutter `+` now adds a comment on any line of a file that can store comments.
- A blank comment is not saved and says so.
- The new comment appears as soon as you save it, before any prompt about ignoring `.local-review/`.

## [0.1.1]

- Copy All finds repos under `~/git` and under the open folders by searching for `.local-review`, instead of remembering roots between sessions.
- Copy All skips a folder where git tracks `.local-review/` or cannot be asked. It writes nothing there and names the folder in the prompt and the warning.
- The search stops after 20000 folders and says which folder it gave up on.
- The ignore offer asks git first, writes only to the repo's own private `.git/info/exclude`, and falls back to `.gitignore` only outside a repo.
- A reply typed for a thread with no store root is no longer lost.
- Clearer messages when a comment cannot be saved.
- Linux and macOS only: git is not run on Windows.

## [0.1.0]

- First release of the file-backed fork (`stefanthorpe.local-review`).
- Comments are saved as `.local-review/<path>.review.json` at the git repo or worktree root, so agents can read, reply to and resolve them.
- Copy All copies a prompt listing the open threads.
