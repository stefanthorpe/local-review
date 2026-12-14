export interface Suggestion {
  before: string;
  after: string;
}
interface SuggestionMatch {
  start: number;
  end: number;
  after: string;
}
const STALE_NOTE =
  "_This suggestion is stale: the text to replace is no longer in the file, so it cannot be applied._";
// A bare carriage return is a line break too, so it cannot hide lines from the preview.
const lines = (text: string) => text.split(/\r\n|\r|\n/);
// The fence is one backtick longer than the longest run inside the suggestion, so the content
// cannot close the block early.
const fenceFor = (content: string) => {
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
};
const CONTEXT_LIMIT = 200;
const CONTEXT_KEPT = 60;
const NBSP = "\u00a0";
const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);
// Backslash-escapes what Markdown would act on, so document text is shown as typed. A URL scheme's
// colon is escaped too, which stops a bare address from becoming a link.
const escapeInline = (text: string) =>
  text.replace(/[\\`*_~[\]<>|&]/g, "\\$&").replace(/:(?=\/\/)/g, "\\:");
// What a line must not start with: indentation that makes a code block, and block markers.
const escapeLineStart = (text: string) => {
  const indent = /^\s*/.exec(text)?.[0] ?? "";
  const rest = text.slice(indent.length);
  return (
    NBSP.repeat(indent.length) +
    rest.replace(/^(?:[#>+=-]|\d+(?=[.)]))/, (lead) =>
      /\d/.test(lead) ? `${lead}\\` : `\\${lead}`,
    )
  );
};
const tokens = (line: string) => line.match(/\s+|\S+/g) ?? [];
const keepTail = (context: string) => {
  if (context.length <= CONTEXT_KEPT) {
    return context;
  }
  const cut = context.length - CONTEXT_KEPT;
  const kept = context.slice(cut);
  return `…${!isSpace(context[cut - 1]) && !isSpace(context[cut]) ? kept.replace(/^\S+/, "") : kept}`;
};
const keepHead = (context: string) => {
  if (context.length <= CONTEXT_KEPT) {
    return context;
  }
  const kept = context.slice(0, CONTEXT_KEPT);
  return `${!isSpace(context[CONTEXT_KEPT - 1]) && !isSpace(context[CONTEXT_KEPT]) ? kept.replace(/\S+$/, "") : kept}…`;
};
// One changed line with the change marked inside it: the common leading and trailing words stay
// as context, the differing words in between are struck out and re-shown in bold. Undefined when
// the difference is whitespace alone, which marks cannot show.
const markLine = (before: string, after: string): string | undefined => {
  const a = tokens(before);
  const b = tokens(after);
  const room = Math.min(a.length, b.length);
  let head = 0;
  while (head < room && a[head] === b[head]) {
    head++;
  }
  let tail = 0;
  while (tail < room - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) {
    tail++;
  }
  const removed = a.slice(head, a.length - tail).join("");
  const added = b.slice(head, b.length - tail).join("");
  if (!removed.trim() && !added.trim()) {
    return undefined;
  }
  const edges = (added.trim() ? added : removed).match(/^(\s*)[\s\S]*?(\s*)$/);
  const marks = [
    removed.trim() && `~~${escapeInline(removed.trim())}~~`,
    added.trim() && `**${escapeInline(added.trim())}**`,
  ]
    .filter(Boolean)
    .join(" ");
  let lead = a.slice(0, head).join("");
  let trail = a.slice(a.length - tail).join("");
  if (Math.max(before.length, after.length) > CONTEXT_LIMIT) {
    lead = keepTail(lead);
    trail = keepHead(trail);
  }
  const opening = escapeLineStart(escapeInline(lead + (edges?.[1] ?? "")));
  return `${opening}${marks}${edges?.[2] ?? ""}${escapeInline(trail)}`;
};
// The prose view: each line of the suggestion in wrapping Markdown, changed lines marked in place.
const proseView = (before: string[], after: string[]): string | undefined => {
  const out: string[] = [];
  for (const [i, old] of before.entries()) {
    const next = after[i] as string;
    if (old === next) {
      out.push(old === "" ? NBSP : escapeLineStart(escapeInline(old)));
      continue;
    }
    const marked = markLine(old, next);
    if (marked === undefined) {
      return undefined;
    }
    out.push(marked);
  }
  return out.join("\n\n");
};
// The text the extension shows for a suggestion; an agent never hand-writes it. When the line
// count is unchanged the change is marked inside each line; otherwise (and for a deletion) it is a
// fenced `diff` block. Document text never reaches the output as live Markdown or HTML.
export const renderSuggestion = (suggestion: Suggestion, stale: boolean): string => {
  const before = lines(suggestion.before);
  const after = lines(suggestion.after);
  const prose =
    suggestion.after !== "" && before.length === after.length
      ? proseView(before, after)
      : undefined;
  let shown = prose;
  if (shown === undefined) {
    const body = [
      ...before.map((line) => `- ${line}`),
      ...(suggestion.after === "" ? [] : after.map((line) => `+ ${line}`)),
    ];
    const fence = fenceFor(body.join("\n"));
    shown = `${fence}diff\n${body.join("\n")}\n${fence}`;
  }
  return stale ? `${shown}\n\n${STALE_NOTE}` : shown;
};
// Where to apply a suggestion: the whole-line occurrence of `before` nearest `line` (0-based),
// the earlier one on a tie. `after` comes back in the document's own line endings. The
// replacement is returned as data and never goes through a replace pattern. Candidates are tried
// only at line starts, so the scan is linear in the text. A deletion takes the line break with
// the lines (the break before them when they end the file), so no blank line is left; the preview
// document is built from the same range.
export const locateSuggestion = (
  text: string,
  suggestion: Suggestion,
  line: number,
): SuggestionMatch | undefined => {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const before = lines(suggestion.before).join(eol);
  let best: { start: number; distance: number } | undefined;
  let at = 0;
  for (let lineNumber = 0; at <= text.length; lineNumber++) {
    const end = at + before.length;
    if (
      text.startsWith(before, at) &&
      (end === text.length || text[end] === "\n" || text.startsWith("\r\n", end))
    ) {
      const distance = Math.abs(lineNumber - line);
      if (!best || distance < best.distance) {
        best = { start: at, distance };
      }
    }
    const next = text.indexOf("\n", at);
    if (next === -1) {
      break;
    }
    at = next + 1;
  }
  if (!best) {
    return undefined;
  }
  let start = best.start;
  let end = start + before.length;
  if (suggestion.after === "") {
    if (end < text.length) {
      end += text.startsWith("\r\n", end) ? 2 : 1;
    } else if (start > 0) {
      start -= text.startsWith("\r\n", start - 2) ? 2 : 1;
    }
  }
  return { start, end, after: lines(suggestion.after).join(eol) };
};
