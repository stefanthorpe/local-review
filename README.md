# Local Review

![Local Review](https://raw.githubusercontent.com/yumazak/local-review/main/images/screenshot.png)

A VS Code extension for quickly collecting code review comments and sharing them with AI Agents like Claude Code, GitHub Copilot, or other AI assistants.

This fork is `stefanthorpe.local-review`. Uninstall upstream `yumazak.local-review` to avoid duplicate commands and keybindings.

## Why Local Review?

![Usage Demo](https://raw.githubusercontent.com/yumazak/local-review/main/images/demo.gif)

When reviewing code with AI Agents, you often need to:
1. Point out specific lines that need attention
2. Collect multiple comments across different files
3. Share all feedback in a structured format

Local Review streamlines this workflow by letting you add comments directly in VS Code and share persistent review threads with AI agents through files in the repository.

## Features

- Add comments to any line in the editor or diff view
- Comments are displayed as VS Code discussion threads
- Save threads to `.local-review/` and see agent replies in the editor

## Usage

### Adding Comments

1. Place cursor on the line you want to comment
2. Press `Cmd+Shift+C` (macOS) or `Ctrl+Shift+C` (Windows/Linux)
3. Type your comment in the box that opens under the line, then press `Ctrl+Enter` (`Cmd+Enter` on macOS) or click **Add Comment**. `Escape` hides the box without saving; the shortcut brings it back with what you typed.
4. The comment appears as a discussion thread on that line

You can also click the `+` in the gutter next to any line of a file that can store comments, or use the editor context menu. Nothing is saved until you submit. An empty comment is not saved. On a line that already has a comment, the shortcut opens that thread (it does not close it); click in its reply box to answer. If another extension (for example GitHub Pull Requests) also offers comments on the line, VS Code asks which one to use.

### Copying All Comments

1. Press `Cmd+Shift+Enter` (macOS) or `Ctrl+Shift+Enter` (Windows/Linux)
2. A prompt listing open threads is copied to the clipboard; paste it once to your agent. Threads remain on disk and replies appear in the editor.

### Managing Threads

Use Reply to add a message, Resolve when the change is made, and Reopen to return a resolved thread to open. Click the trash icon to delete the whole thread, including replies.

### Suggested Changes

An agent can attach a suggested change to a thread. The thread then shows it as its own comment, placed after the agent's latest reply (after the first comment when the user spoke last), so no comment text can hide it. In a Markdown document the change is shown word by word across the whole suggestion: removed words struck out and added words in bold, with the unchanged words around them. A paragraph an agent re-wraps shows only the words that changed, because a soft line break counts as a space. List items, table rows, headings and quotes keep their own lines. Code blocks and front matter inside a Markdown document get the plain diff block too, as does every other file; so does any Markdown suggestion that changes more than a soft wrap (tabs, runs of spaces, trailing spaces, a hard break, indentation, line endings, front matter, HTML or code), adds or removes blocks, or deletes lines. The diff block shows the lines the two sides share at the start and end as context. A heavily rewritten sentence reads as one struck-out and one bold span. Text from the document is shown exactly as written and never acts as Markdown, HTML or a link. On an open thread with a suggestion, **Apply Suggestion** makes the edit in the file, adds an "Applied the suggestion." comment and resolves the thread. Deleting lines takes their line break too, so no blank line is left. **Show Suggestion Diff** opens VS Code's diff editor with the file as it is on the left and the file with the change applied on the right, exactly what Apply would leave. If the text to replace has changed, the thread says the suggestion is stale and it cannot be applied. When the text appears more than once, the occurrence nearest the thread's line is used. Code detection marks the union of several readings of the fences and errs towards the plain diff block; it is not a Markdown parser, some shapes are still misread (for example a fence left unclosed inside a list item), and Show Suggestion Diff always shows the true change. Apply and Show Suggestion Diff act only on what was shown: if the suggestion in the review file or the file's code classification has changed since the thread was drawn, they change nothing, refresh the thread and warn.

The review file is written as soon as you apply a suggestion, but the edit itself stays in the editor, unsaved (or is saved at once if auto-save is on), like any other edit. Undo reverses the edit but does not reopen the thread; use **Reopen** for that. A thread that is resolved without the "Applied the suggestion." comment was declined, and an agent must not make the change itself.

## Output Format

With `copyOnComment` enabled, each new comment is copied in this format:

```
src/extension.ts:42 check the initialization
src/utils/parser.ts:15 this logic seems duplicated
```

## File format and agent workflow

Each file's threads live in `.local-review/<source path>.review.json` at the root of the git repo or worktree that holds the file. Under `~/git`, that root is found by walking up to the nearest `.git`, so it works whatever folder you opened. Other files use the open folder. Files in neither cannot take comments.

Each review file has a root-relative POSIX `file` path and `version: 1`. A thread has a unique `id`, a 1-based `line`, the trimmed line text as `anchor`, an `open` or `resolved` status, and a `comments` array. Each comment has an `id`, `author`, Markdown `body`, and ISO UTC `at` timestamp. A thread may also have a `suggestion`: `{ "before": "...", "after": "..." }`, where `before` is the exact existing text (one or more whole lines, non-empty, no trailing newline) and `after` is the replacement, which must differ from `before` (an empty string deletes the lines and their line break). Unknown fields are preserved.

The extension writes a versioned `.local-review/README.md` guide. In a repo, if git does not already ignore `.local-review/`, it offers to add it to the repo's private `.git/info/exclude`. That file is never committed. A folder outside any repo gets an offer to add it to `.gitignore`. Tip: add `.local-review/` to your global git ignore and the prompt never appears.

Copy All collects threads from these places: the open folders, repos under `~/git`, repos under the open folders, and roots used this session. It skips a folder where git tracks `.local-review/` or where git cannot be asked, because those files may not be yours. The prompt names each skipped folder.

Add comments, use Copy All, then paste the prompt once to your agent. It reads the guide and review files, replies in each thread, and may resolve its own fixes. External edits appear in the editor. Deleting the last thread removes its review file.

Threads follow matching anchor text within 50 lines; if no match is found they are marked outdated. Renaming a source file does not move its review file. Malformed or unsupported review files are skipped with a warning and are not overwritten.

## Use Cases

### Code Review with Claude Code

1. Open a diff view of changes you want to review
2. Add comments to lines that need attention
3. Ask Claude Code to read `.local-review/README.md` and the review files
4. Read replies and resolve or reopen threads in the editor

### Collecting Feedback for AI Refactoring

1. Browse through code and mark areas for improvement
2. Add comments describing what should be changed
3. Share the collected comments with your AI assistant

## Commands

| Command | Shortcut | Description |
|---------|----------|-------------|
| Local Review: Add Comment to Current Line | `Cmd+Shift+C` | Add a comment to the current line |
| Local Review: Copy All Comments | `Cmd+Shift+Enter` | Copy a prompt listing open review threads |

## Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `localReview.useAbsolutePath` | `false` | Use absolute file paths instead of relative paths in comments |
| `localReview.copyOnComment` | `false` | Automatically copy comment to clipboard when adding a new comment |

### Example Configuration

```json
// .vscode/settings.json
{
  "localReview.useAbsolutePath": true,
  "localReview.copyOnComment": false
}
```

## Requirements

- Visual Studio Code 1.108.0 or higher
- Linux or macOS. This fork does not support Windows.
- `git` on your PATH

## Development

```bash
pnpm install
pnpm run compile
pnpm run test:unit
pnpm test
```
