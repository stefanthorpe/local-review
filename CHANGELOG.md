# Change Log

All notable changes to this extension are listed here.

## [0.2.0]

- A thread can carry a suggested change (`suggestion` with `before` and `after`). It shows as a diff under the first comment.
- **Apply Suggestion** on an open thread edits the file (left unsaved), adds an "Applied the suggestion." comment and resolves the thread. If the text has changed it warns and changes nothing.
- **Show Suggestion Diff** opens the file next to the file with the suggestion applied.
- A suggestion whose text is no longer in the file is marked stale.
- Agent guide v6 documents the field; a malformed suggestion refuses the review file like any other schema error.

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
