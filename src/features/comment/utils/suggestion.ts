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
const lines = (text: string) => text.split(/\r?\n/);
// The fence is one backtick longer than the longest run inside the suggestion, so the content
// cannot close the block early.
const fenceFor = (content: string) => {
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
};
// The diff the extension shows for a suggestion; an agent never hand-writes it. An empty `after`
// is a deletion, so it adds no lines.
export const renderSuggestion = (suggestion: Suggestion, stale: boolean): string => {
  const body = [
    ...lines(suggestion.before).map((line) => `- ${line}`),
    ...(suggestion.after === "" ? [] : lines(suggestion.after).map((line) => `+ ${line}`)),
  ];
  const fence = fenceFor(body.join("\n"));
  const block = `${fence}diff\n${body.join("\n")}\n${fence}`;
  return stale ? `${block}\n\n${STALE_NOTE}` : block;
};
// Where to apply a suggestion: the whole-line occurrence of `before` nearest `line` (0-based),
// the earlier one on a tie. `after` comes back in the document's own line endings. The
// replacement is returned as data and never goes through a replace pattern.
export const locateSuggestion = (
  text: string,
  suggestion: Suggestion,
  line: number,
): SuggestionMatch | undefined => {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const before = lines(suggestion.before).join(eol);
  let best: { start: number; distance: number } | undefined;
  let lineAtStart = 0;
  let scanned = 0;
  for (let at = text.indexOf(before); at !== -1; at = text.indexOf(before, at + 1)) {
    const end = at + before.length;
    if (
      (at === 0 || text[at - 1] === "\n") &&
      (end === text.length || text[end] === "\n" || text.startsWith("\r\n", end))
    ) {
      for (; scanned < at; scanned++) {
        if (text[scanned] === "\n") {
          lineAtStart++;
        }
      }
      const distance = Math.abs(lineAtStart - line);
      if (!best || distance < best.distance) {
        best = { start: at, distance };
      }
    }
  }
  return (
    best && {
      start: best.start,
      end: best.start + before.length,
      after: lines(suggestion.after).join(eol),
    }
  );
};
