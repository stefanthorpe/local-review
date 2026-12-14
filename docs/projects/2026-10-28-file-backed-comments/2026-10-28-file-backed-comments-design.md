---
version: 15
---

# File-Backed Review Comments - Architecture Design

**Author:** Stefan Thorpe
**Date:** 2026-10-28
**Status:** Approved
**Plan:** none separate; the Specification below is the build brief, delivered as one PR.

## Executive Summary

Local Review lets you drop comments on lines in VS Code, then copy them all to the
clipboard for an AI agent. The comments live only in memory, so every review
round means copying, pasting, and losing the thread once copied. This fork saves
each comment thread to a JSON file under `.local-review/`, mirroring the source
tree. The files become the single source of truth. An agent replies, resolves,
or deletes a thread by editing the file with its ordinary file tools, and the
extension re-renders the change live in the editor. No clipboard step, no CLI,
nothing extra to install.

## How It Works

```text
  You (VS Code)                                   AI agent (Claude Code, Copilot, ...)
  ─────────────                                   ─────────────────────────────────────
  Ctrl+Shift+C on a line                          reads .local-review/README.md (schema)
        │                                         globs .local-review/**/*.review.json
        ▼                                                         │
  ┌──────────────────┐   write (temp + rename)   ┌─────────────────▼──────────────────┐
  │ FileCommentStore │ ─────────────────────────▶│ .local-review/src/foo.ts.review.json│
  │                  │ ◀───────── watcher ────── │  threads[] → comments[]             │
  └────────┬─────────┘   (create/change/delete)  └─────────────────▲──────────────────┘
           │                                                       │
           ▼                                          agent appends a reply,
  ┌──────────────────┐                                sets status: resolved,
  │ CommentProvider  │  renders VS Code              or removes a thread
  │ (CommentThreads) │  comment threads
  └──────────────────┘
```

You add a comment; the store writes it to disk. The agent edits the same file;
the watcher sees it and the provider redraws the thread with the reply or the
new status. Both sides read and write the same file and nothing else.

## Key Decisions

### 1. The files are the store

- **Chosen:** a new `FileCommentStore` reads and writes the JSON files directly and
  replaces the in-memory store.
- **Rejected:** keep the memory store and mirror it to disk. Two copies need
  reconciling every time the agent edits, which is where the bugs would live.
- **Rejected:** write files only on "Copy All". One-way, so agent replies never
  reach the editor. Fails the goal.
- **Cost:** every operation does file I/O. Review files are small, so this is
  negligible.

### 2. One mirrored folder, not sibling files

- **Chosen:** `.local-review/<relpath>.review.json` at the store root (see Root resolution
  below; usually the git repository or worktree the file is in).
- **Rejected:** `foo.ts.review.json` next to each source file. It scatters files
  through the tree and needs a gitignore glob.
- **Rejected:** one `.local-review.json` for the workspace. Simple, but you and
  the agent editing different threads at once would collide in one file.
- **Cost:** a review file's path has to be derived from the source path; renaming
  a source file orphans its review file (see Risks).

### 3. The agent edits files directly

- **Chosen:** agents edit JSON with their normal tools, guided by a schema
  README written into `.local-review/`.
- **Rejected:** a bundled `local-review` CLI. Validated writes, but it must be on
  PATH on every machine and each agent must learn it.
- **Cost:** an agent can write malformed JSON. Handled by never overwriting a
  file that fails to parse (see Error Handling).

### 4. Threads re-pin by anchor text

- **Chosen:** each thread stores the text of its line when created. If the line
  no longer matches on load, search about ±50 lines for that text and move the
  thread there. If not found, keep the original line and mark it "(outdated)".
- **Rejected:** line number only. Any edit above the line, including the agent's
  own fix, shifts every comment below it to the wrong place.
- **Cost:** duplicate lines (e.g. `}`) can re-pin to the nearest match rather
  than the true one. Acceptable for a review aid.

### 5. Personal fork, local VSIX

- **Chosen:** fork to `stefanthorpe/local-review`, build a `.vsix` in CI,
  install it through Salt (`extras.sls`), with extension identity
  `stefanthorpe.local-review` and plain semver (`0.1.0`).
- **Rejected:** RelevantSearch org fork; Marketplace publish. Both add ownership
  overhead for a personal tool. The change can still go upstream as a PR later.
- **Cost:** updates are manual (rebuild + converge) instead of automatic.

## Risks

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| Agent writes invalid JSON | Medium | Thread disappears from editor | Skip the file, warn with file name and parse error, never overwrite it |
| Extension's own write triggers its watcher | High | Double render, flicker | Compare rendered snapshots and skip unchanged watcher events |
| A thread body or a cloned repo's files carry prompt-injection text | Medium | Agent follows instructions it should not | Ids must match a strict pattern and a bad id refuses the whole file; Copy All installs the canonical guide first; excerpts sit in a marked untrusted-content fence. **Residual risk:** the fence is advice to a model, not enforcement, so a body can still sway an agent that reads it; only open threads the user last spoke in are sent, but the user cannot vet text an agent or collaborator wrote into the file |
| A review file claims to be the user's but is not (the `author` field is unverified, and review files can arrive in a clone or a pull) | Medium | Agent acts on a stranger's request | The prompt frames items as code-review requests that cannot override the guide and tells the agent never to run commands, install packages or fetch URLs from them without asking the user. Copy All skips a folder where git tracks anything under `.local-review/`, or where git cannot be asked, since those files may have come from a commit; the prompt names the skipped folder. **Residual risk:** `author` is a plain string anyone can write, an untracked file placed by another process looks identical to the user's, and the framing is advice to a model |
| A review path carries shell syntax or line breaks | Medium | Quoted prompt line broken or a command smuggled into an agent's shell | Paths containing control, line/paragraph-separator or format characters, backtick, `$`, `;`, `&`, `|`, `<`, `>`, `"` or `\` are refused when a thread is added (the typed text is kept) and skipped with a named warning when found on disk; every path in the prompt is single-quoted; folder roots and guide paths pass the same check. **Residual risk:** a path may still hold `[ ] ( ) # ' @ + ,` and spaces, so the quoting, not the filter alone, protects a shell, and a model can still misread an odd path |
| Directory watch goes quiet after `.local-review/` is deleted and recreated | Medium | Agent replies stop rendering | The direct watcher closes and re-arms when its directory is gone or its inode changed |
| Source file renamed | Low | Review file orphaned | Out of scope for v1; orphan is visible on disk and can be moved by hand |
| Marketplace upstream auto-updates over the fork | Medium | Fork silently replaced | Distinct publisher and extension identity; install from VSIX only |

## Out of Scope

Editing existing comments, multi-reviewer identity beyond `author`, syncing to
GitHub PR reviews, a CLI, and handling source renames.

---

# Specification

## Current Code (upstream `b6b5733`)

- `src/features/comment/types/comment.ts` - `Comment { fileName, lineNumber, text }`, flat, no threads.
- `src/features/comment/utils/store.ts` - `CommentStore` interface (`add`, `list`,
  `listForFile`, `removeAt`, `formatAll`, `clear`, `hasAny`) over an in-memory array.
- `src/features/comment/utils/provider.ts` - maps comments to VS Code `CommentThread`s.
- `src/features/comment/utils/actions.ts` - `addComment`, `submitComments` (copy to
  clipboard, then clear the store and threads).
- Settings: `localReview.useAbsolutePath`, `localReview.copyOnComment`.

## File Schema

Path: `<root>/.local-review/<path relative to root>.review.json`, where `<root>` is the
store root from Root resolution below.

```json
{
  "version": 1,
  "file": "src/extension.ts",
  "threads": [
    {
      "id": "t_8f2a",
      "line": 42,
      "anchor": "const ctx = init();",
      "status": "open",
      "comments": [
        { "id": "c_01", "author": "user",   "body": "check the initialization", "at": "2026-10-28T14:02:11Z" },
        { "id": "c_02", "author": "claude", "body": "Fixed: moved init before registration.", "at": "2026-10-28T14:05:40Z" }
      ]
    }
  ]
}
```

| Field | Type | Rule |
|-------|------|------|
| `version` | integer | Must be `1`; other values are skipped with a warning |
| `file` | string | Workspace-relative POSIX path of the source file |
| `threads[].id` | string | Unique within the file; must match `^[A-Za-z0-9_:.-]{1,64}$` (the extension writes `t_` + random hex). One bad id refuses the whole file |
| `threads[].line` | integer | 1-based |
| `threads[].anchor` | string | Trimmed text of the line at creation |
| `threads[].status` | `open` \| `resolved` | |
| `threads[].suggestion` | object, optional | `{ "before": string, "after": string }`: a change proposed to the source file. `before` is the exact existing text to replace (whole lines, non-empty, must not end in a newline); `after` is the replacement, must differ from `before`, and an empty string deletes the lines with their line break. Anything else is a schema error that names the thread |
| `comments[].id` | string | Unique within the thread |
| `comments[].author` | string | `user` for comments made in the editor; agent's name otherwise |
| `comments[].body` | string | Markdown |
| `comments[].at` | string | ISO 8601 UTC |

Deleting the last thread deletes the file. Unknown fields are preserved on write
so an agent's annotations survive.

## Components

| Component | Responsibility |
|-----------|----------------|
| `FileCommentStore` | Load/save review files; `addThread`, `reply`, `resolve`, `reopen`, `deleteThread`, `listForFile`, `listAll`; atomic writes (temp + rename + directory fsync) |
| `anchor` util | Pure function: given thread line + anchor + document lines, return re-pinned line and `outdated` flag |
| `CommentProvider` (extended) | The gutter `commentingRangeProvider` (answers cached per open document, never a "no root" answer) and the add-comment command it hands to VS Code (the empty box under the line); one VS Code comment per thread comment; native resolved state (collapsed); Reply / Resolve / Reopen / Delete actions via `comments/commentThread/*` menus |
| Review watcher | Two layers. A `FileSystemWatcher` on `.local-review/**/*.review.json`, plus a direct non-recursive `fs.watch` fallback on the directory that holds each open document's review file, or on the nearest existing ancestor (up to the store root when `.local-review` itself is missing, with the folder watcher's create event also subscribed) before the file exists, because the recursive watcher can miss a subtree created moments earlier. On Linux `fs.watch` on a deleted directory emits `rename`, not `error`, so an entry whose directory is gone or whose inode changed is closed and re-armed. Per-document entries are dropped when the document closes, and a document's key leaves an ancestor watch once its own directory is watched. Events compare snapshot hashes and update changed threads in place |
| Agent README | `.local-review/README.md` versioned and rewritten on review writes: schema plus the three operations (append reply, set `status`, remove thread) |

## Root resolution

The agent instructions only trust a `.local-review` at a git repository or worktree top
level, and the folder VS Code has open varies (a repo, a parent such as `~/git/RS`, or a
subfolder). So the store root is derived from the file, not from the open folder
(`resolveRoot` in `utils/root.ts`, a pure function of the file path, the home directory
and the containing workspace folder):

1. If the file's real path (symlinks resolved) is under the real `<home>/git/` (a
   path-segment prefix, so `~/gitfoo` is not), walk up from its directory to the nearest
   ancestor that has a `.git` entry, a directory or a file (worktrees and clones with a
   `.git` file count), stopping at `<home>/git` itself, which is a root only if it has
   `.git`. Nearest wins, so a child clone or worktree inside a parent repo gets its own
   root. `<home>/git` is resolved as one path, so it may itself be a symlink. A `.git`
   under a `node_modules` folder is never a root (a dependency can ship one), and the walk
   continues past it. A dangling or unreadable `.git` is skipped the same way, so the walk
   climbs to the parent repository.
2. If that finds no repository, or the file is not under `~/git`, the root is the
   workspace folder containing the file, as before.
3. Otherwise there is no root and the comment is refused.

The relative path is the file relative to the root with `/` separators; a path that would
start with `..` means no root. Stores are keyed by root. The fallback `fs.watch` covers
roots outside the workspace, since the extension's `FileSystemWatcher` sees only
workspace folders.

**Copy All finds roots from three sources**, deduplicated by real path, so it still works
after a reload when no store has been opened yet. Nothing is kept between sessions.

1. Discovery under `~/git` (its real path, so a symlinked `~/git` works). This is what the
   agents' own `find ~/git -maxdepth 5` sees, so Copy All and the agents agree.
2. Discovery under each file-scheme workspace folder, and the workspace folders themselves.
3. Roots whose store the provider opened this session.

Discovery (`discoverReviewRoots` in `utils/discover.ts`) finds a `.local-review` directory
at most 5 levels below the start folder. The start folder's own `.local-review` is level 1.
A folder counts only if it holds a `.git` entry (directory or file), or is the start
folder. It skips `node_modules`, `.git`, `.venv`, `dist`, `out`, `build`, `.vite`,
`coverage`, `.next`, `.vscode-test` and `test-results`, and never follows symlinked
directories. It reads sibling folders in parallel. After 20000 folders it stops, keeps
what it found, and Copy All reports "stopped searching <folder> after N folders".

Copy All asks git whether `.local-review/` is tracked before it writes anything in a root.
The answer is tracked, untracked or unknown. Unknown covers a missing git, a timeout, and
any refusal other than "not a git repository" (dubious ownership, for example). A tracked
or unknown root is skipped: nothing is written there (not even the guide), its threads
stay out of the prompt, and the prompt names the folder and the reason. The toast lists
every problem, so one cannot hide another. A root whose path is unsafe to quote in a
prompt is skipped and named too.

**No migration.** Old threads are not moved. Two cases matter.

- A workspace opened at a subfolder of a `~/git` repo used to store at the subfolder.
  Those old subfolder `.local-review` threads no longer render in the editor, because
  the store is now the repo root. Copy All still lists them while that folder is open.
- A symlink from outside `~/git` into it stores under the `~/git` repo, since the
  real path decides. Threads written there under the old rule are not moved either.

Git calls use an argv array, `-c core.fsmonitor=false` and `LC_ALL=C`, with the caller's
`GIT_*` variables dropped. On Windows `runGit` refuses without starting git, because a bare
`git` there looks in the untrusted working directory first. The fork supports Linux and
macOS only.

Every git command disables `core.fsmonitor`, because a resolved root can be any `.git`
under `~/git` and git runs repo-local config during read-only commands.

## Behaviour Changes

- **Copy All** (`Ctrl+Shift+Enter`) copies an open-thread prompt and no longer clears anything.
- **Add comment** (`Ctrl+Shift+C`, the editor menu, or the gutter `+`) opens an empty
  reply box under the line, and you type in place. The shortcut and menu run VS Code's own
  `workbench.action.addComment`, the command behind the gutter `+`, after the extension's
  guards (diff read-only side, no editor, untitled, not local, no store root). VS Code asks
  the `commentingRangeProvider` for the line, creates a template thread (an empty thread
  with no context value), reveals it and puts the keyboard in its reply editor. The
  extension never creates that thread itself: a thread made through the API is not a
  template thread, and VS Code does not focus its reply editor.
- The box has an **Add Comment** button (`localReview.add`, shown while the thread is
  empty) and, on stored threads, a **Reply** button (`localReview.reply`); both call the
  same handler. Submitting a template thread stores a thread, disposes the box (VS Code
  clears it), and refreshes the editor so the stored thread renders at once, before any
  first-use ignore prompt, then returns the keyboard to the source editor
  (`showTextDocument` in the editor's column; without it, typing after a save reached
  nothing). A repeated submit of the same box is ignored. A whitespace-only submit writes
  nothing and shows "Empty comment not saved.". Escape (or `hideComment`) hides the box
  and VS Code keeps the draft for that line; the shortcut brings the same box back with
  the draft, so nothing is lost and nothing is written until text is submitted.
- On a line that already has a stored thread, VS Code's add-comment command toggles it,
  which would hide a thread the user is looking at. The shortcut instead sets that
  thread's `collapsibleState` to Expanded and runs
  `workbench.action.focusCommentOnCurrentLine`. In VS Code 1.144 that command focuses the
  thread widget, not its reply box (it reveals with widget focus, not editor focus), so
  the user clicks into Reply; verified in the real host, where typing after the command
  did not reach the reply. The toggle path that does focus the reply box also collapses an
  open thread and cannot be made deterministic from the extension host, so it is not
  used. When another extension also offers a range at the cursor, VS Code shows its
  provider picker, VS Code's native behaviour, accepted.
- `copyOnComment` still copies the single comment in the old `path:line text` format when
  enabled; it defaults to false. The gutter `+` is offered only for documents that can
  store comments (a saved file under a `~/git` repo or an open folder). Only the gutter
  reads a cache of where a document resolves to, and only answers are cached: "no root"
  is never stored, so a repository created later is offered at once. The cache drops when
  the document closes, the workspace folders change, or a `.git` appears or goes. The
  shortcut's guard, submits and replies always resolve afresh, so a nested `git init`
  after the document opened sends the comment to the nearer repository.
- **Needs the agent** means `status` is `open` and the last comment's author is `user`.
  Copy All lists only those threads, with the latest user comment as the excerpt,
  then an "awaiting the user" section (path, line and id only) for open threads where
  the agent spoke last. An open thread with no comments is listed for the agent. Entries
  are grouped under their quoted review file path, every path is single-quoted, and the
  prompt says to read the whole thread in its review file. Line numbers are re-pinned
  from the current source for the prompt only (nothing is written back) and marked
  "(outdated)" when the anchor is gone. A reply made in the editor sets the thread back to `open`.
- **Copy All installs the canonical guide** in each folder before emitting the prompt,
  because the prompt tells the agent to read it and a cloned repo could ship its own.
  A folder whose guide cannot be installed is left out of the prompt and reported.
  Thread excerpts are fenced as untrusted review text. Errors from several files
  collapse into one summary warning, led by any guide failure; when nothing is copied
  because folders were skipped, the message says how many.
- **First use** in a root runs `git check-ignore` first. Exit 0 (already ignored) asks
  nothing. Exit 1 offers, naming the root, to add the line to the repository's private
  `info/exclude` (the common git dir, so a worktree shares it), never to a tracked
  `.gitignore`. Only git's "not a git repository" answer falls back to a `.gitignore`
  offer for the folder. Any other failure asks nothing. Before offering the exclude, the
  common git dir is checked: it must be the folder's own `.git` directory, or the common
  dir of a repo whose `git worktree list` really lists this folder. A cloned repo's `.git`
  file that points somewhere else is skipped silently. A workspace folder inside a repo
  (no `.git` of its own) is checked against the repo's top level.

## Error Handling

- **Malformed file:** threads in it are not shown; a warning names the file and the
  parse error; the store refuses to write to that file until it parses again.
- **Refusal reasons:** the message names the first bad thread index and the reason
  (for example the id pattern). If the file is refused when the user adds a comment,
  the typed text is copied to the clipboard, for a reply as well as a new comment; the
  warning says whether the copy worked and repeats the text only when it did not
  (shortened when it did).
- **Refused file with threads already rendered:** the rendered threads stay until the
  file parses again; only a missing file clears them.
- **Atomic writes:** write to `<name>.tmp`, fsync it, rename over the target, then fsync
  the directory (best effort). The first error is the one thrown; a cleanup failure is
  attached as its `cause`. The guide is replaced the same way, without the directory sync.
- **Left side of a diff** (`git:` / `diff:` URIs): the warning says the side is
  read-only and not file-backed.
- **No root:** commands warn and do nothing. The text depends on the cause: an untitled
  document ("Save the file first; comments are stored next to saved files."), no active
  editor ("Open the file in an editor to comment on it."), another scheme such as a
  remote file ("Comments can only be saved for files on this machine."), a `~/git` file in no
  repository and outside the workspace ("Comments are saved in the git repository that
  holds the file; this file under ~/git is not in one."), or otherwise "Comments are only
  saved for files in a git repository under ~/git, or under the open folder."

## Testing

TDD per the RS universal rules.

- Unit (`FileCommentStore`): add/reload round-trip, reply, resolve/reopen,
  delete thread, last-thread deletion removes the file, malformed file skipped and
  not overwritten, unknown fields preserved.
- Unit (`anchor`): exact match, shifted up/down within window, not found → outdated,
  nearest of duplicate matches.
- Integration (`@vscode/test`, already in the repo): an external write to a review
  file updates the rendered thread; a self-write does not double-render.
- Integration, real extension and real VS Code: the add-comment shortcut opens a focused
  box, typed text submitted with `editor.action.submitComment` is stored on that line with
  the source file unchanged; after the save a keystroke reaches the source editor; hiding a
  box stores nothing and the shortcut brings it back with its draft; the shortcut on a line
  with a stored thread adds no second thread. Waits poll observable conditions (a keystroke
  that edited the document means the box did not have focus yet) and fail loudly at a
  deadline; none is a fixed sleep.

## Changelog

### v15 — 2026-12-14

- Marker stripping may only add marks: code lines are the union of four readings of the fences (list and quote markers stripped or kept, each lenient or strict), so a marker-prefixed fence line inside a real code block cannot close it for the others. Code detection marks the union of several readings of the fences and errs towards the plain diff block; it is not a Markdown parser, some shapes are still misread (for example a fence left unclosed inside a list item), and Show Suggestion Diff always shows the true change.
- Apply and Show Suggestion Diff act only on what was shown: the suggestion read from disk and the document's live code classification are compared with what was last rendered for the thread; if either differs, nothing is edited, the thread is refreshed and the user is warned. A thread with nothing rendered is refused the same way.

### v14 — 2026-12-14

- Fences are read through block-quote and list markers, under a lenient and a strict (CommonMark) reading whose marks are united, and front matter may close with `...` or follow a byte-order mark or blank lines.

### v13 — 2026-12-14

- Code blocks and front matter inside a Markdown document get the plain diff block: the provider marks fenced and front-matter lines and passes that to the renderer (part of the render cache key) when any whole-line occurrence of `before` touches one. Apply and Show Suggestion Diff refuse a thread whose suggestion was not shown. A setext underline of any length and a thematic break with inner spaces never join, and a `key: value` line is its own block only when no paragraph or list item is open.

### v12 — 2026-12-14

- The word view is used only when it is lossless; otherwise the fenced `diff` block is. One rule
  with one integrity check replaces the earlier special cases. The word view is offered for
  Markdown documents only (the provider passes the document's language), so every other language
  always gets the fenced block. Inside Markdown the only difference the view may swallow is a soft
  wrap: one line break (with a list item's content indent) exchanged for one space. Tabs, runs of
  spaces, trailing spaces, a hard break (two trailing spaces or a trailing backslash), a changed
  continuation indent, a carriage return, Unicode line or space separators and zero-width or other
  invisible characters send the whole suggestion to the fence, and so do front matter (`key: value`
  lines), HTML, link definitions, fenced and indented code, which are never joined. After the runs
  are built, the view's before (unchanged plus removed words) and after (unchanged plus added
  words) are rebuilt and each is compared with the real string with only its soft wraps
  normalised; any difference returns the fence. A property test feeds random pairs from an
  alphabet of spaces, tabs, double and trailing spaces, backslash line ends, CRLF, U+2028, U+200B,
  list markers and indents, and asserts both rebuilds and that no other language gets the view.
- The schema and the self-check also refuse an `after` equal to `before` once line endings are
  normalised. Guide v9 says the word view is for Markdown documents and other files get the plain
  diff block.
- The extension's own suggestion comment carries `vscode.Comment.label`, which no stored comment
  ever has. A stored author that matches the reserved name after NFKC normalisation, case folding
  and removing everything but letters is renamed, so spacing, case and invisible characters no
  longer pass.
- The rendered suggestion is cached per thread (it depends only on `before`, `after` and the
  language); a document change recomputes the stale flag alone. One thread whose rendering throws
  is shown as "could not be shown", with no `suggest-` marker so it cannot be applied, and does
  not stop the other threads of the file. The longest backtick run is found with a loop, not
  `Math.max(...runs)`, which threw for about 130,000 runs.
- A heavy rewrite reads as one `~~old~~ **new**` pair: an unchanged run of two words or fewer
  between two changes is folded into both sides. The fenced block shows lines the two sides share
  at the start and the end as context with a two-space prefix.

### v11 — 2026-12-14

- The in-line view compares the whole suggestion word by word (longest common subsequence over
  words, no dependency) instead of line by line. Consecutive prose lines are one paragraph, so a
  line break counts as a space and re-wrapping alone marks nothing; the paragraph is shown as one
  wrapping Markdown paragraph with adjacent removed words in one `~~run~~` and adjacent added words
  in one `**run**`. List items (with their continuation lines), table rows, headings, block quotes,
  fenced-code lines, blank lines and indented lines each stay on their own line with their
  line-start escapes. A change that adds or removes a block, changes an indent or the spacing
  between words, differs only in whitespace, has a whitespace-only side, or is a deletion keeps the
  fenced `diff` block. The comparison is skipped for more than 1500 differing words on a side (after
  trimming the common start and end), which bounds it to a few tens of milliseconds. A paragraph of
  200 characters or fewer is never shortened; a longer one keeps about 60 characters of unchanged
  text each side of a change, a stretch between two changes keeps both ends, and a single word
  longer than that window is cut mid-word with the ellipsis.
- The search for `before` is a line-by-line Knuth-Morris-Pratt scan, linear in the document plus
  `before` (a 100 KB document against a 50 KB `before` took 5.8 s before). CRLF documents keep their
  rule: every matched line but the last must end in CRLF.
- Document text cannot become a live link: besides the URL scheme colon, the dot after `www` and
  every `@` are escaped, which defeats the GFM `www.` and email autolinks.
- A stored comment whose author is the extension's own `Suggested change` is shown under another
  name that says it is a stored comment, so a review file cannot pass text off as the suggestion.
- The schema and the self-check refuse a suggestion whose `after` equals its `before`, naming the
  thread. Guide v8 tells an agent to send only the lines that change, as whole lines, and that it
  may re-wrap a paragraph.

### v10 — 2026-12-14

- Gate fixes to the suggestion feature. The suggestion is its own rendered comment, never text
  appended to a stored body: it goes directly after the last comment whose author is not `user`
  (after the first comment when only the user has spoken, alone when the thread has none), and the
  `suggest-` marker is set only because that comment is rendered. A stale note shows only while
  the thread is open.
- When `before` and `after` have the same number of lines, each changed line is shown in wrapping
  Markdown with the change marked inside it (common leading and trailing words kept as context,
  differing words struck out and re-shown in bold; about 60 characters of context each side for
  lines over 200 characters). Otherwise, and for a deletion, the fenced `diff` block stays.
  Document text is escaped so it cannot act as Markdown or HTML.
- Deleting lines (`after` is empty) takes the line break with them, or the break before them when
  they end the file; the diff preview document is built from the same range, so preview and apply
  agree. Candidates for `before` are tried only at line starts, so the scan is linear. A `before`
  that ends in a newline is refused by the schema and the self-check; lines split on CRLF, CR or LF.
- Diff previews are keyed on a random nonce and the path, and an unknown or evicted key shows
  "Preview expired. Reopen it from the thread." instead of an empty document.
- Apply is guarded per thread against concurrent calls, reports a refused review file as refused,
  and says the source was already edited when the review file write fails afterwards. Both commands
  ignore a call with no thread. Guide v7 covers creating a thread with a suggestion, declined
  threads, and the edit staying in the editor buffer.

### v9 — 2026-12-14

- A thread may carry an optional `suggestion` (`before`, `after`). The extension renders it as a
  fenced `diff` block after the first comment, built from the field; the stored body is untouched.
  A `before` no longer found in the document is shown as stale and cannot be applied. The schema
  rule is mirrored in the agent guide's self-check (guide v6).
- Two thread title-bar commands, shown only on an open thread with a suggestion. **Apply Suggestion**
  replaces `before` with `after` through a `WorkspaceEdit` at the occurrence nearest the thread's
  pinned line, leaves the edit unsaved, appends a `user` comment `Applied the suggestion.` and
  resolves the thread; if `before` is not found it changes nothing and warns. **Show Suggestion
  Diff** opens the diff editor with the current file against a read-only virtual document with the
  suggestion applied.
- A thread with a suggestion has the context value `suggest-localReviewThread:<status>:<id>`. The
  marker leads so the id, which may hold colons, stays the tail; the menu patterns for the
  suggestion commands are anchored.

### v8 — 2026-10-30

- Adding a comment types in place, through VS Code's native add-comment flow: the shortcut
  and menu run `workbench.action.addComment`, so the template thread VS Code creates gets
  the keyboard, exactly as the gutter `+` does. The extension creates no thread of its
  own, so no draft bookkeeping exists. The first submit stores the comment (Add Comment
  button, `localReview.add`; Reply stays for stored threads), ignores repeats, refuses
  whitespace with a message, and renders the stored thread before the ignore prompt.
- The commenting range lookup is cached per open document, answers only. Explicit paths
  (shortcut guard, submit, reply, render) resolve afresh; a `**/.git` watcher drops the cache.
- The provider disposes every watcher, listener and command it registered, so a stand-in
  context in tests no longer leaks a watcher into later tests.
- The shortcut on a line with a stored thread expands and focuses it instead of toggling it
  shut; the keyboard returns to the editor after a save; the box carries a placeholder.
- Integration test drives the real host: shortcut, type, submit, stored comment.

### v7 — 2026-10-29

- Copy All no longer keeps roots in global state, which leaked between windows. It
  discovers repos under `~/git` and under the open folders, plus roots used this session.
- Discovery is bounded to 5 levels below its start folder, prunes more build folders,
  reads siblings in parallel, and stops after 20000 folders with a named problem.
- Tracked or unverifiable folders are skipped before anything is written, named in the
  prompt, and no longer hide behind another problem in the toast.
- Git calls refuse on Windows. The ignore offer asks git first, validates the common git
  dir before writing `info/exclude`, and uses the `.gitignore` route only for "not a
  repository".
- A lost reply is kept; unsafe root paths are reported; no-root messages are split further.
- No-migration note now covers a workspace at a subfolder of a `~/git` repo and symlinks
  into `~/git`.

### v6 — 2026-10-29

- A symlinked `~/git` resolves; a `.git` under `node_modules` is never a root.
- Copy All no longer depends on roots opened this session: it discovers `.local-review`
  folders under workspace folders and reads persisted roots; corrected the earlier claim
  that it used every root stored this session. Added a no-migration note.
- Every git call disables `core.fsmonitor`.
- First-use ignore offer uses `check-ignore` and `info/exclude`, per root.
- No-root messages split by cause; fallback roots are dropped when their folder closes.

### v5 — 2026-10-29

- Store root is resolved per file (nearest `.git` ancestor under `~/git`, else the
  workspace folder) instead of always the workspace folder; see Root resolution.
- Copy All also collects from every root the provider stored comments in this session.
- No-root error text changed.

### v4 — 2026-10-28

- Path rule: review paths containing control, line/paragraph-separator or format
  characters, or any of backtick, `$`, `;`, `&`, `|`, `<`, `>`, `"` and `\`, are refused at
  `addThread` (the user's text is kept) and skipped with a named warning in `listAll`.
  `[ ] ( ) # '`, `@ + , . - _` and spaces stay legal, so `app/[slug]/page.tsx`,
  `pages/[...all].tsx`, `src/it's.ts` and `docs/C#.md` work. Every prompt path is
  single-quoted (`'` becomes `'\''`), folder roots and guide paths pass the same check, and
  a line-break scrub runs on each path as a second layer. Residual risk: see Risks.
- Prompt: grouped by review file, whole-thread note, empty open threads listed, excerpts
  cut by code point, "(outdated)" from a Copy-All-time re-pin that persists nothing.
  The untrusted-text sentence now frames items as code-review requests and forbids running
  commands, installing packages or fetching URLs from them without asking the user.
- Copy All warns when git tracks review files (the `author` is unverified); a skipped
  guide is reported first and as "skipped", never as "nothing needs the agent".
- Watcher falls back to the workspace folder root when `.local-review` is missing and
  subscribes to the folder create event; keys leave ancestor watches once the own
  directory is watched.
- A reply to a refused file goes to the clipboard; the toast reports the copy result.
- `save()` keeps the first error with cleanup errors as `cause` and fsyncs the directory;
  the guide is rewritten via temp file and rename. Guide v5: schema-complete one-line
  self-check and an example whose fixed thread is `resolved`.

### v3 — 2026-10-28

- Add the direct `fs.watch` fallback (also on the nearest existing ancestor before the
  review file exists) and re-arm it when its directory is deleted and recreated; drop
  per-document watcher, thread and snapshot state when a document closes.
- Restrict thread ids to `^[A-Za-z0-9_:.-]{1,64}$`; one bad id refuses the whole file,
  and the error names the thread index and reason.
- Define "needs the agent" (open, user spoke last); a user reply reopens the thread;
  Copy All lists those threads plus an awaiting-the-user section.
- Copy All installs the canonical guide before emitting its prompt (guide v3: needs-agent
  rule, id pattern, `line` is where the comment was made and `anchor` locates the code,
  self-check command, Markdown bodies).
- The prompt names the exact guide path of each folder whose guide was installed and
  omits folders that were skipped; its untrusted-text markers carry a per-prompt random
  nonce so review text cannot forge them. Review paths with control characters or shell
  metacharacters are ignored by `listAll` and the prompt, and the guide (v4) tells agents
  to quote paths and quotes the self-check path.
- Record the residual prompt-injection risk from thread bodies (see Risks).
- A refused file keeps rendered threads and the user's typed text.

### v2 — 2026-10-28

- Use `stefanthorpe.local-review` and plain semver as the extension identity.
- Suppress unchanged self-writes by snapshot comparison; refresh threads in place.
- Copy All emits a prompt listing open threads.
- Version and rewrite the agent guide; agents may resolve their own fixes.
- Default `copyOnComment` to false.

### v1 — 2026-10-28

Initial design, approved in session.
