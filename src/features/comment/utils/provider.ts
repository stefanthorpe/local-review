import * as vscode from "vscode";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { addGitExclude, addReviewIgnore, FileCommentStore } from "./file-store";
import { isNoRepository, ownGitDir, runGit } from "./git";
import { repin } from "./anchor";
import {
  locateSuggestion,
  renderSuggestion,
  suggestionInCode,
  withStale,
  type Suggestion,
} from "./suggestion";
import { isUnderGitHome, resolveRoot } from "./root";
import { getEditorFileName } from "../../editor/utils/detector";
import { formatStandardComment } from "./format";

export interface CommentProvider {
  startComment(uri: vscode.Uri): Promise<void>;
  submitReply(reply: vscode.CommentReply): Promise<void>;
  refreshForEditor(editor?: vscode.TextEditor): void;
  clearAllThreads(): void;
  roots(): string[];
  dispose(): void;
}

const SAVE_FIRST = "Save the file first; comments are stored next to saved files.";
const NO_EDITOR = "Open the file in an editor to comment on it.";
const NOT_LOCAL = "Comments can only be saved for files on this machine.";
const NOT_IN_REPO =
  "Comments are saved in the git repository that holds the file; this file under ~/git is not in one.";
const SUGGESTION_SCHEME = "local-review-suggestion";
// Marks a thread that carries a suggestion. It leads the context value, so the id, which may hold
// colons, stays the tail that operate() reads and the menus' anchored patterns cannot be spoofed
// by an id.
const SUGGESTION_MARKER = "suggest-";
// Right-hand documents of open suggestion diffs, kept for the content provider.
const MAX_PREVIEWS = 20;
const PREVIEW_EXPIRED = "Preview expired. Reopen it from the thread.";
const SUGGESTION_AUTHOR = "Suggested change";
// Only the extension's own suggestion comment carries this label; a stored comment never does, so
// the label, not the author name, tells the real one from an imitation.
const SUGGESTION_LABEL = "Local Review suggestion";
// A stored comment whose author name reads as the suggestion's (compared as letters only, after
// NFKC normalisation and case folding, so spacing, case and invisible characters do not matter) is
// shown under this name instead, so a review file cannot pass its text off as the suggestion.
const IMPOSTOR_AUTHOR = `${SUGGESTION_AUTHOR} (stored comment, not from the extension)`;
const lettersOnly = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}]/gu, "");
const RESERVED_AUTHOR = lettersOnly(SUGGESTION_AUTHOR);
const SUGGESTION_UNSHOWN = "_This suggestion could not be shown, so it cannot be applied._";
const SUGGESTION_CHANGED_WARNING =
  "This suggestion changed since it was shown. Check it again before applying.";
const SUGGESTION_UNSHOWN_WARNING = "This suggestion could not be shown, so it cannot be applied.";
const NOT_STORABLE =
  "Comments are only saved for files in a git repository under ~/git, or under the open folder.";

export const createCommentProvider = (
  context: vscode.ExtensionContext,
  copyToClipboard: (text: string) => Promise<boolean>,
  controller = vscode.comments.createCommentController("localReview", "Local Review"),
  registerCommands = true,
): CommentProvider => {
  const threads = new Map<string, Map<string, vscode.CommentThread>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const snapshots = new Map<string, string>();
  // One direct watch per directory, shared by the open documents (keys) that rely on it.
  const dirWatchers = new Map<
    string,
    { watcher: fs.FSWatcher; ino: number | undefined; keys: Set<string> }
  >();
  let dirTimer: ReturnType<typeof setTimeout> | undefined;
  const stores = new Map<string, FileCommentStore>();
  // Roots that fell back to the workspace folder because no repository holds the file; they go
  // when that folder is closed, while repository roots stay for the session.
  const fallbackRoots = new Set<string>();
  const resolveUncached = (uri: vscode.Uri) => {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    const found = resolveRoot(
      uri.fsPath,
      os.homedir(),
      folder?.uri.scheme === "file" ? folder.uri.fsPath : undefined,
    );
    return found && { ...found, folder };
  };
  // Where a document's comments live. Every explicit path (the shortcut's guard, a submit, a
  // reply, a render) resolves afresh, so a repository created after the document opened is seen.
  const resolveFor = (uri: vscode.Uri) =>
    uri.scheme === "file" ? resolveUncached(uri) : undefined;
  // Only the gutter, which asks on every render, reads this cache: it needs a walk up the file
  // system each time. Only an answer is cached, never "no root", so a repository created later is
  // offered at once. Dropped when the document closes, the workspace folders change or a `.git`
  // appears or goes.
  const rootCache = new Map<string, ReturnType<typeof resolveUncached>>();
  const cachedRootFor = (uri: vscode.Uri) => {
    if (uri.scheme !== "file") {
      return undefined;
    }
    const key = uri.toString();
    let found = rootCache.get(key);
    if (!found) {
      found = resolveUncached(uri);
      if (found) {
        rootCache.set(key, found);
      }
    }
    return found;
  };
  const storeFor = (uri: vscode.Uri) => {
    const resolved = resolveFor(uri);
    if (!resolved) {
      return undefined;
    }
    const folder = resolved.folder;
    let store = stores.get(resolved.root);
    if (!store) {
      if (
        resolved.root === folder?.uri.fsPath &&
        !fs.existsSync(path.join(resolved.root, ".git"))
      ) {
        fallbackRoots.add(resolved.root);
      }
      store = new FileCommentStore(resolved.root, (message) => {
        void vscode.window.showWarningMessage(message);
      });
      stores.set(resolved.root, store);
    }
    return { store, relative: resolved.relative, root: resolved.root };
  };
  // The rendered suggestion of each thread, by file and thread id. It depends on the suggestion,
  // the language and whether the document holds it in code or front matter, so a document change
  // that moves no line across a fence recomputes the stale note alone.
  const suggestionBodies = new Map<string, { key: string; body: string }>();
  const renderKey = (suggestion: Suggestion, language: string, inCode: boolean) =>
    JSON.stringify([suggestion.before, suggestion.after, language, inCode]);
  // Whether the document holds the suggestion in code or front matter, as the renderer is told.
  const inCodeOf = (text: string, suggestion: Suggestion, language: string) =>
    language === "markdown" && suggestionInCode(text, suggestion);
  const suggestionBody = (
    id: string,
    suggestion: Suggestion,
    language: string,
    inCode: boolean,
  ) => {
    const key = renderKey(suggestion, language, inCode);
    const cached = suggestionBodies.get(id);
    if (cached?.key === key) {
      return cached.body;
    }
    const body = renderSuggestion(suggestion, false, language, inCode);
    suggestionBodies.set(id, { key, body });
    return body;
  };
  const clear = (key: string) => {
    for (const thread of threads.get(key)?.values() ?? []) {
      thread.dispose();
    }
    threads.delete(key);
    for (const id of suggestionBodies.keys()) {
      if (id.startsWith(`${key}\0`)) {
        suggestionBodies.delete(id);
      }
    }
  };
  const inodeOf = (dir: string) => {
    try {
      return fs.statSync(dir).ino;
    } catch {
      return undefined;
    }
  };
  const closeDirWatcher = (dir: string) => {
    dirWatchers.get(dir)?.watcher.close();
    dirWatchers.delete(dir);
  };
  // VS Code's recursive watcher can miss writes inside a directory created moments
  // earlier (the new subtree is not watched yet), so each directory that holds a
  // rendered review file (or could soon hold one) also gets a direct, non-recursive
  // watch. On Linux a watch on a deleted directory goes quiet without an error, so an
  // entry whose directory is gone or has been replaced is closed and re-armed.
  const watchDirectory = (dir: string, key: string) => {
    const existing = dirWatchers.get(dir);
    if (existing) {
      if (existing.ino !== undefined && inodeOf(dir) === existing.ino) {
        existing.keys.add(key);
        return;
      }
      closeDirWatcher(dir);
    }
    try {
      const ino = inodeOf(dir);
      const watcher = fs.watch(dir, () => {
        if (inodeOf(dir) !== ino) {
          closeDirWatcher(dir);
        }
        clearTimeout(dirTimer);
        dirTimer = setTimeout(() => {
          dirTimer = undefined;
          onChange();
        }, 50);
      });
      watcher.on("error", () => closeDirWatcher(dir));
      dirWatchers.set(dir, { watcher, ino, keys: new Set([key]) });
    } catch {
      // The directory vanished or cannot be watched; the VS Code watcher still applies.
    }
  };
  // The directory to watch for a review file: its own folder once it exists, otherwise the
  // nearest existing ancestor up to the store root, so a first agent-made file is
  // seen even when .local-review itself does not exist yet.
  const watchTarget = (reviewFile: string, root: string) => {
    for (let dir = path.dirname(reviewFile); ; dir = path.dirname(dir)) {
      if (inodeOf(dir) !== undefined) {
        return dir;
      }
      if (dir === root || dir === path.dirname(dir)) {
        return undefined;
      }
    }
  };
  // Drops the key from every directory watch except `keep`, closing watches nobody needs.
  const release = (key: string, keep?: string) => {
    for (const [dir, entry] of dirWatchers) {
      if (dir === keep) {
        continue;
      }
      entry.keys.delete(key);
      if (!entry.keys.size) {
        closeDirWatcher(dir);
      }
    }
  };
  const forget = (key: string) => {
    rootCache.delete(key);
    clear(key);
    snapshots.delete(key);
    clearTimeout(timers.get(key));
    timers.delete(key);
    release(key);
  };
  // Everything the provider registered with VS Code (also handed to the extension context, which
  // disposes it a second time at shutdown). A provider built on a stand-in context, as the tests
  // do, must still release its watchers and listeners itself.
  const own: vscode.Disposable[] = [];
  let disposed = false;
  const register = (...items: vscode.Disposable[]) => {
    own.push(...items);
    context.subscriptions.push(...items);
  };
  const refreshForEditor = (editor?: vscode.TextEditor) => {
    if (!editor || disposed) {
      return;
    }
    const document = editor.document;
    const uri = document.uri;
    const info = storeFor(uri);
    if (!info) {
      return;
    }
    let exists = true;
    const reviewFile = path.join(info.root, ".local-review", `${info.relative}.review.json`);
    const key = uri.toString();
    const target = watchTarget(reviewFile, info.root);
    if (target) {
      watchDirectory(target, key);
      // Once the document's own directory exists, its earlier ancestor watch is redundant.
      release(key, target);
    }
    try {
      fs.lstatSync(reviewFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        exists = false;
      }
    }
    const values = exists ? info.store.readThreads(info.relative) : [];
    if (!values) {
      // A refused or unreadable file keeps what is already rendered until it is fixed.
      return;
    }
    const lines = Array.from(
      { length: editor.document.lineCount },
      (_, i) => editor.document.lineAt(i).text,
    );
    const text = lines.join("\n");
    const snapshot = createHash("sha256")
      .update(JSON.stringify([values, lines, document.languageId]))
      .digest("hex");
    if (snapshots.get(key) === snapshot) {
      return;
    }
    snapshots.set(key, snapshot);
    const rendered = threads.get(key) ?? new Map<string, vscode.CommentThread>();
    const remaining = new Set(rendered.keys());
    for (const item of values) {
      const pinned = repin(item.line, item.anchor, lines);
      const line = Math.max(0, Math.min(lines.length - 1, pinned.line - 1));
      const range = new vscode.Range(line, 0, line, 0);
      const comments: vscode.Comment[] = item.comments.map((c) => ({
        body: new vscode.MarkdownString(c.body),
        mode: vscode.CommentMode.Preview,
        author: { name: lettersOnly(c.author) === RESERVED_AUTHOR ? IMPOSTOR_AUTHOR : c.author },
      }));
      let applicable = false;
      if (item.suggestion) {
        // Its own comment, so no stored body can hide or swallow it: directly after the last
        // comment that is not the user's, else after the first, else the only one. One
        // suggestion that cannot be rendered must not stop the other threads of the file, so it
        // is shown as unshown and carries no marker, which is what makes Apply available.
        const lastOther = item.comments.map((c) => c.author !== "user").lastIndexOf(true);
        const at = lastOther >= 0 ? lastOther + 1 : Math.min(1, comments.length);
        let shown = SUGGESTION_UNSHOWN;
        try {
          const stale = item.status === "open" && !locateSuggestion(text, item.suggestion, 0);
          shown = withStale(
            suggestionBody(
              `${key}\0${item.id}`,
              item.suggestion,
              document.languageId,
              inCodeOf(text, item.suggestion, document.languageId),
            ),
            stale,
          );
          applicable = true;
        } catch {
          suggestionBodies.delete(`${key}\0${item.id}`);
        }
        comments.splice(at, 0, {
          body: new vscode.MarkdownString(shown),
          mode: vscode.CommentMode.Preview,
          author: { name: SUGGESTION_AUTHOR },
          label: SUGGESTION_LABEL,
        });
      }
      let thread = rendered.get(item.id);
      if (!thread) {
        thread = controller.createCommentThread(uri, range, comments);
        rendered.set(item.id, thread);
        thread.canReply = true;
        thread.collapsibleState =
          item.status === "resolved"
            ? vscode.CommentThreadCollapsibleState.Collapsed
            : vscode.CommentThreadCollapsibleState.Expanded;
      } else {
        thread.range = range;
        thread.comments = comments;
      }
      remaining.delete(item.id);
      thread.label = pinned.outdated ? "Local Review (outdated)" : "Local Review";
      thread.contextValue = `${applicable ? SUGGESTION_MARKER : ""}localReviewThread:${item.status}:${item.id}`;
      thread.state =
        item.status === "resolved"
          ? vscode.CommentThreadState.Resolved
          : vscode.CommentThreadState.Unresolved;
    }
    for (const id of remaining) {
      rendered.get(id)?.dispose();
      rendered.delete(id);
      suggestionBodies.delete(`${key}\0${id}`);
    }
    threads.set(key, rendered);
  };
  // A refused save must not lose what the user typed: offer it back on the clipboard and
  // say honestly whether that worked. A long text is echoed only when the copy failed.
  const keepText = async (error: unknown, text: string) => {
    const copied = await copyToClipboard(text);
    const points = Array.from(text);
    const shown = copied
      ? points.length > 200
        ? `${points.slice(0, 200).join("")}…`
        : text
      : points.length > 2000
        ? `${points.slice(0, 2000).join("")}…`
        : text;
    void vscode.window.showWarningMessage(
      `Could not save your comment: ${error}. ${
        copied
          ? "Your text was copied to the clipboard"
          : "Your text could not be copied to the clipboard, so it is repeated here"
      }: ${shown}`,
    );
  };
  const threadId = (thread: vscode.CommentThread) =>
    thread.contextValue?.replace(/^(?:suggest-)?localReviewThread:(?:open|resolved):/, "");
  const operate = (
    thread: vscode.CommentThread,
    fn: (store: FileCommentStore, file: string, id: string) => void,
    typed?: string,
  ) => {
    const uri = thread.uri;
    const info = storeFor(uri);
    const id = threadId(thread);
    if (id === thread.contextValue) {
      return;
    }
    if (!info || !id) {
      // A reply was typed for a thread whose file no longer maps to a store; do not lose it.
      if (typed !== undefined) {
        void keepText(new Error("no store root for this file"), typed);
      }
      return;
    }
    try {
      fn(info.store, info.relative, id);
      for (const editor of vscode.window.visibleTextEditors) {
        if (editor.document.uri.toString() === thread.uri.toString()) {
          refreshForEditor(editor);
        }
      }
    } catch (error) {
      if (typed === undefined) {
        void vscode.window.showWarningMessage(String(error));
      } else {
        void keepText(error, typed);
      }
    }
  };
  const refreshOpenEditors = (uri: vscode.Uri) => {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === uri.toString()) {
        refreshForEditor(editor);
      }
    }
  };
  // The text of the suggestion's file as the editor holds it (unsaved edits included), the stored
  // suggestion and where it would apply, or the reason it cannot.
  const suggestionTarget = async (thread: vscode.CommentThread) => {
    const info = storeFor(thread.uri);
    const id = threadId(thread);
    if (!info || !id || id === thread.contextValue) {
      return undefined;
    }
    const items = info.store.readThreads(info.relative);
    if (!items) {
      void vscode.window.showWarningMessage(
        "The review file for this file is refused or cannot be read, so the suggestion cannot be applied. Fix the file first; the earlier warning says what is wrong.",
      );
      return undefined;
    }
    const item = items.find((t) => t.id === id);
    if (!item?.suggestion) {
      void vscode.window.showWarningMessage("This thread has no suggestion to apply.");
      return undefined;
    }
    // The menu hides both commands on a thread whose suggestion was not shown; the handlers refuse
    // it too, so the edit never lands on text the reader was not shown.
    if (!thread.contextValue?.startsWith(SUGGESTION_MARKER)) {
      void vscode.window.showWarningMessage(SUGGESTION_UNSHOWN_WARNING);
      return undefined;
    }
    const document = await vscode.workspace.openTextDocument(thread.uri);
    // What is applied or previewed is what was drawn: the suggestion on disk and the document's
    // live code classification must match what was last rendered for this thread.
    const shown = suggestionBodies.get(`${thread.uri.toString()}\0${id}`);
    if (
      shown?.key !==
      renderKey(
        item.suggestion,
        document.languageId,
        inCodeOf(document.getText(), item.suggestion, document.languageId),
      )
    ) {
      void vscode.window.showWarningMessage(SUGGESTION_CHANGED_WARNING);
      refreshOpenEditors(thread.uri);
      return undefined;
    }
    const match = locateSuggestion(
      document.getText(),
      item.suggestion,
      thread.range?.start.line ?? 0,
    );
    if (!match) {
      void vscode.window.showWarningMessage(
        "The suggestion was not found in the file; the text it replaces has changed.",
      );
      return undefined;
    }
    return { info, id, item, document, match };
  };
  // Threads whose suggestion is being applied: a second call for the same thread, made while the
  // first is awaiting VS Code, would otherwise edit the file a second time.
  const applying = new Set<string>();
  const applySuggestion = async (thread?: vscode.CommentThread) => {
    if (!thread) {
      return;
    }
    const key = `${thread.uri.toString()}\n${threadId(thread)}`;
    if (applying.has(key)) {
      return;
    }
    applying.add(key);
    try {
      const target = await suggestionTarget(thread);
      if (!target) {
        return;
      }
      const { info, id, item, document, match } = target;
      if (item.status !== "open") {
        void vscode.window.showWarningMessage("Reopen the thread before applying its suggestion.");
        return;
      }
      const from = document.positionAt(match.start);
      const to = document.positionAt(match.end);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        thread.uri,
        new vscode.Range(from.line, from.character, to.line, to.character),
        match.after,
      );
      if (!(await vscode.workspace.applyEdit(edit))) {
        void vscode.window.showWarningMessage(
          "VS Code refused the edit; the suggestion was not applied.",
        );
        return;
      }
      // The edit stays unsaved in the editor like any other edit.
      try {
        info.store.applySuggestion(info.relative, id);
      } catch (error) {
        void vscode.window.showWarningMessage(
          `The source file was already edited, but the review file could not be updated: ${error}`,
        );
        return;
      }
      refreshOpenEditors(thread.uri);
    } catch (error) {
      void vscode.window.showWarningMessage(String(error));
    } finally {
      applying.delete(key);
    }
  };
  // Right-hand documents of suggestion diffs, each under a random nonce and bound to the path it
  // was issued for.
  const previews = new Map<string, { path: string; text: string }>();
  const showSuggestionDiff = async (thread?: vscode.CommentThread) => {
    if (!thread) {
      return;
    }
    try {
      const target = await suggestionTarget(thread);
      if (!target) {
        return;
      }
      const { document, match } = target;
      const text = document.getText();
      const key = randomBytes(16).toString("hex");
      previews.set(key, {
        path: thread.uri.path,
        text: text.slice(0, match.start) + match.after + text.slice(match.end),
      });
      if (previews.size > MAX_PREVIEWS) {
        previews.delete(previews.keys().next().value as string);
      }
      const right = vscode.Uri.from({
        scheme: SUGGESTION_SCHEME,
        path: thread.uri.path,
        query: key,
      });
      await vscode.commands.executeCommand(
        "vscode.diff",
        thread.uri,
        right,
        `${path.basename(thread.uri.fsPath)} (suggested change)`,
      );
    } catch (error) {
      void vscode.window.showWarningMessage(String(error));
    }
  };
  if (registerCommands) {
    register(
      vscode.commands.registerCommand("localReview.deleteComment", (thread: vscode.CommentThread) =>
        operate(thread, (s, f, id) => s.deleteThread(f, id)),
      ),
      vscode.commands.registerCommand("localReview.resolve", (thread: vscode.CommentThread) =>
        operate(thread, (s, f, id) => s.resolve(f, id)),
      ),
      vscode.commands.registerCommand("localReview.reopen", (thread: vscode.CommentThread) =>
        operate(thread, (s, f, id) => s.reopen(f, id)),
      ),
      vscode.commands.registerCommand("localReview.applySuggestion", applySuggestion),
      vscode.commands.registerCommand("localReview.showSuggestionDiff", showSuggestionDiff),
      vscode.workspace.registerTextDocumentContentProvider(SUGGESTION_SCHEME, {
        provideTextDocumentContent: (uri) => {
          const preview = previews.get(uri.query);
          return preview && preview.path === uri.path ? preview.text : PREVIEW_EXPIRED;
        },
      }),
      vscode.commands.registerCommand("localReview.add", (reply: vscode.CommentReply) =>
        submitReply(reply),
      ),
      vscode.commands.registerCommand("localReview.reply", (reply: vscode.CommentReply) =>
        submitReply(reply),
      ),
    );
  }
  controller.options = { placeHolder: "Comment for the agent (Ctrl+Enter to save)" };
  controller.commentingRangeProvider = {
    // The gutter "+" is offered for every line of a document whose comments can be stored.
    provideCommentingRanges: (document) =>
      cachedRootFor(document.uri)
        ? [new vscode.Range(0, 0, Math.max(0, document.lineCount - 1), 0)]
        : undefined,
  };
  const watcher = vscode.workspace.createFileSystemWatcher("**/.local-review/**/*.review.json");
  const folderWatcher = vscode.workspace.createFileSystemWatcher("**/.local-review");
  const gitWatcher = vscode.workspace.createFileSystemWatcher("**/.git");
  function onChange() {
    for (const editor of vscode.window.visibleTextEditors) {
      refreshForEditor(editor);
    }
  }
  register(
    watcher,
    folderWatcher,
    gitWatcher,
    gitWatcher.onDidCreate(() => rootCache.clear()),
    gitWatcher.onDidDelete(() => rootCache.clear()),
    vscode.workspace.onDidCloseTextDocument((document) => forget(document.uri.toString())),
    vscode.workspace.onDidChangeWorkspaceFolders((event) => {
      rootCache.clear();
      for (const folder of event.removed) {
        if (fallbackRoots.delete(folder.uri.fsPath)) {
          stores.delete(folder.uri.fsPath);
        }
      }
    }),
    folderWatcher.onDidCreate(onChange),
    folderWatcher.onDidDelete(onChange),
    watcher.onDidCreate(onChange),
    watcher.onDidChange(onChange),
    watcher.onDidDelete(onChange),
    vscode.workspace.onDidChangeTextDocument((e) => {
      for (const editor of vscode.window.visibleTextEditors) {
        if (editor.document === e.document) {
          const key = editor.document.uri.toString();
          clearTimeout(timers.get(key));
          timers.set(
            key,
            setTimeout(() => {
              timers.delete(key);
              refreshForEditor(editor);
            }, 150),
          );
        }
      }
    }),
  );
  // Offers to keep `.local-review/` out of version control. Git decides first: already ignored
  // asks nothing; not ignored offers the repo-private exclude file, never a tracked .gitignore;
  // only git's "not a repository" answer for a folder with no `.git` entry falls back to a .gitignore in the folder. Any other
  // failure (no git, a timeout, an unvouched-for git dir) is an unknown state and is not worth a
  // prompt.
  const offerIgnore = async (root: string) => {
    const name = path.basename(root);
    try {
      let route: "exclude" | "gitignore";
      try {
        await runGit(root, ["check-ignore", "-q", ".local-review/"]);
        return;
      } catch (error) {
        if ((error as { code?: unknown }).code === 1) {
          route = "exclude";
        } else if (isNoRepository(root, error)) {
          route = "gitignore";
        } else {
          return;
        }
      }
      const gitDir = route === "exclude" ? await ownGitDir(root).catch(() => undefined) : undefined;
      if (route === "exclude" && !gitDir) {
        return;
      }
      const answer = await vscode.window.showInformationMessage(
        route === "exclude"
          ? `Ignore .local-review/ in ${name}?`
          : `Add .local-review/ to .gitignore in ${name}?`,
        "Add",
      );
      if (answer !== "Add") {
        return;
      }
      if (gitDir) {
        addGitExclude(gitDir);
      } else {
        addReviewIgnore(root);
      }
    } catch (error) {
      void vscode.window.showWarningMessage(`Failed to update the ignore rules: ${error}`);
    }
  };
  // Hands over to VS Code's own add-comment command, the one behind the gutter "+". It asks the
  // commenting range provider for the line, opens an empty reply box under it and puts the
  // keyboard in it. Typing and submitting there reaches localReview.add, which writes the comment.
  // On a line that already has a stored thread it opens that thread for a reply instead.
  const startComment = async (uri: vscode.Uri) => {
    const editor = vscode.window.activeTextEditor;
    if (uri.scheme === "git" || uri.scheme === "diff") {
      void vscode.window.showWarningMessage(
        "This side of the diff is read-only and not file-backed; comment on the working-tree file instead.",
      );
      return;
    }
    if (!resolveFor(uri) || !editor) {
      void vscode.window.showWarningMessage(
        !editor
          ? NO_EDITOR
          : uri.scheme === "untitled"
            ? SAVE_FIRST
            : uri.scheme !== "file"
              ? NOT_LOCAL
              : isUnderGitHome(uri.fsPath, os.homedir())
                ? NOT_IN_REPO
                : NOT_STORABLE,
      );
      return;
    }
    // VS Code's add-comment command toggles a thread that already sits on the line, which would
    // hide one the user is looking at. Open that thread for a reply instead.
    const line = editor.selection.active.line;
    const existing = [...(threads.get(uri.toString())?.values() ?? [])].find(
      (thread) => thread.range?.start.line === line,
    );
    if (existing) {
      existing.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      await vscode.commands.executeCommand("workbench.action.focusCommentOnCurrentLine");
      return;
    }
    await vscode.commands.executeCommand("workbench.action.addComment");
  };
  // Template boxes (the empty thread VS Code opens) whose comment is already stored. The box is
  // disposed after the store, but VS Code can still deliver a second submit for it; that one is
  // ignored. The check and the add run with no await between them, so two submits cannot both pass.
  const submitted = new WeakSet<vscode.CommentThread>();
  // A comment typed into the empty box VS Code opens (from the shortcut or the gutter "+")
  // becomes a stored thread.
  const submitTemplate = async (thread: vscode.CommentThread, typed: string) => {
    if (submitted.has(thread)) {
      return;
    }
    const text = typed.trim();
    if (!text) {
      void vscode.window.showInformationMessage("Empty comment not saved.");
      return;
    }
    const uri = thread.uri;
    const line = thread.range?.start.line ?? 0;
    const info = storeFor(uri);
    const editor = vscode.window.visibleTextEditors.find(
      (e) => e.document.uri.toString() === uri.toString(),
    );
    if (!info || !editor) {
      await keepText(
        new Error(info ? "the file is not open in an editor" : "no store root for this file"),
        text,
      );
      return;
    }
    const first = !fs.existsSync(path.join(info.root, ".local-review", "README.md"));
    try {
      info.store.addThread(info.relative, line + 1, editor.document.lineAt(line).text, text);
    } catch (error) {
      await keepText(error, text);
      return;
    }
    submitted.add(thread);
    thread.dispose();
    refreshForEditor(editor);
    // Closing the box leaves the keyboard nowhere in particular; put it back in the source editor.
    try {
      await vscode.window.showTextDocument(editor.document, {
        viewColumn: editor.viewColumn,
        preserveFocus: false,
      });
    } catch {
      // Focus is a courtesy; the comment is already stored.
    }
    if (first) {
      await offerIgnore(info.root);
    }
    if (vscode.workspace.getConfiguration("localReview").get<boolean>("copyOnComment", false)) {
      await copyToClipboard(
        formatStandardComment({
          fileName: getEditorFileName(editor),
          lineNumber: line,
          text,
        }),
      );
    }
  };
  const submitReply = async (reply: vscode.CommentReply) => {
    const { thread } = reply;
    if (thread.contextValue === undefined) {
      await submitTemplate(thread, reply.text);
      return;
    }
    operate(thread, (s, f, id) => s.reply(f, id, "user", reply.text), reply.text);
  };
  const clearAllThreads = () => {
    for (const key of threads.keys()) {
      clear(key);
    }
    rootCache.clear();
    snapshots.clear();
    for (const timer of timers.values()) {
      clearTimeout(timer);
    }
    timers.clear();
    clearTimeout(dirTimer);
    dirTimer = undefined;
    for (const entry of dirWatchers.values()) {
      entry.watcher.close();
    }
    dirWatchers.clear();
  };
  return {
    startComment,
    submitReply,
    refreshForEditor,
    clearAllThreads,
    roots: () => [...stores.keys()],
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      clearAllThreads();
      for (const item of own) {
        item.dispose();
      }
      controller.dispose();
    },
  };
};
