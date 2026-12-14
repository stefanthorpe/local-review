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
// The word comparison is quadratic in the words that differ, so it is skipped above this many
// words on either side once the common start and end are trimmed: 1500 x 1500 is 2.25 million
// cells, a few tens of milliseconds, and a larger edit is shown as a fenced diff instead.
const MAX_DIFF_TOKENS = 1500;
const NBSP = "\u00a0";
const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);
// Backslash-escapes what Markdown would act on, so document text is shown as typed. A URL scheme's
// colon, the dot after www and an at sign are escaped too, which stops a bare address from
// becoming one of GFM's autolinks (URL, www and email).
const escapeInline = (text: string) =>
  text
    .replace(/[\\`*_~[\]<>|&@]/g, "\\$&")
    .replace(/:(?=\/\/)/g, "\\:")
    .replace(/www\./gi, (www) => `${www.slice(0, 3)}\\.`);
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
const keepTail = (context: string) => {
  if (context.length <= CONTEXT_KEPT) {
    return context;
  }
  const cut = context.length - CONTEXT_KEPT;
  const kept = context.slice(cut);
  const whole =
    !isSpace(context[cut - 1]) && !isSpace(context[cut]) ? kept.replace(/^\S+/, "") : kept;
  // A single token longer than the window is cut mid-token rather than lost.
  return `…${whole.trim() ? whole.trimStart() : kept}`;
};
const keepHead = (context: string) => {
  if (context.length <= CONTEXT_KEPT) {
    return context;
  }
  const kept = context.slice(0, CONTEXT_KEPT);
  const whole =
    !isSpace(context[CONTEXT_KEPT - 1]) && !isSpace(context[CONTEXT_KEPT])
      ? kept.replace(/\S+$/, "")
      : kept;
  return `${whole.trim() ? whole.trimEnd() : kept}…`;
};
// The start and end of a long unchanged stretch between two changes, with one ellipsis between.
const keepEnds = (context: string) =>
  context.length <= 2 * CONTEXT_KEPT
    ? context
    : `${keepHead(context)} ${keepTail(context).slice(1)}`;

// A word, or the start of a block. `key` is what is compared; `sep` is an unusual gap (not a single
// space) after a word inside a line, so a spacing change cannot go unseen. A block start carries
// its indentation in `indent`, which makes an indent change a difference in structure.
interface Token {
  key: string;
  word: string;
  sep: string;
  indent?: string;
}
// Lines that stand alone: headings, block quotes, table rows, rules and setext underlines.
const OWN_LINE = /^(?:#{1,6}(?:\s|$)|>|(?:[-*_]{3,}|={2,})\s*$)|\|/;
const LIST_MARKER = /^(?:[-*+]|\d+[.)])(?:\s|$)/;
const FENCE_OPEN = /^(`{3,}|~{3,})/;
// The suggestion as a flat run of tokens. Consecutive prose lines are one paragraph (a line break
// is a space); a list item takes its continuation lines; every other line is a block of its own.
const tokenize = (text: string): Token[] => {
  const out: Token[] = [];
  let open: "item" | "prose" | undefined;
  let fence: string | undefined;
  const words = (content: string) => {
    for (const match of content.matchAll(/(\S+)(\s*)/g)) {
      const last = match.index + match[0].length === content.length;
      out.push({
        key: `w${match[1]}`,
        word: match[1] as string,
        sep: last || match[2] === " " ? "" : (match[2] as string),
      });
    }
  };
  for (const line of lines(text)) {
    const content = line.trimStart();
    const indent = line.slice(0, line.length - content.length);
    const start = () => out.push({ key: `b${indent}`, word: "", sep: "", indent });
    if (fence !== undefined) {
      start();
      words(content);
      if (new RegExp(`^${fence[0]}{${fence.length},}\\s*$`).test(content)) {
        fence = undefined;
      }
      continue;
    }
    const opener = FENCE_OPEN.exec(content);
    const own = content === "" || opener !== null || OWN_LINE.test(content);
    const marker = LIST_MARKER.test(content);
    if (open && !own && !marker && (open === "item" || indent === "")) {
      words(content);
      continue;
    }
    start();
    words(content);
    fence = opener?.[1];
    open = own ? undefined : marker ? "item" : indent === "" ? "prose" : undefined;
  }
  return out;
};
interface Op {
  op: "=" | "-" | "+";
  token: Token;
}
// The shortest edit between two token runs (longest common subsequence), deletions before
// additions. Undefined when the runs are too large to compare, or when two equal words differ in
// their spacing, which marks cannot show.
const diffTokens = (a: Token[], b: Token[]): Op[] | undefined => {
  let head = 0;
  while (head < a.length && head < b.length && a[head]?.key === b[head]?.key) {
    head++;
  }
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail]?.key === b[b.length - 1 - tail]?.key
  ) {
    tail++;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  if (midA.length > MAX_DIFF_TOKENS || midB.length > MAX_DIFF_TOKENS) {
    return undefined;
  }
  const ops: Op[] = [];
  const same = (x: Token | undefined, y: Token | undefined) => {
    ops.push({ op: "=", token: y as Token });
    return (x as Token).sep === (y as Token).sep;
  };
  for (let i = 0; i < head; i++) {
    if (!same(a[i], b[i])) {
      return undefined;
    }
  }
  const width = midB.length + 1;
  const table = new Uint16Array((midA.length + 1) * width);
  for (let i = midA.length - 1; i >= 0; i--) {
    for (let j = midB.length - 1; j >= 0; j--) {
      table[i * width + j] =
        midA[i]?.key === midB[j]?.key
          ? (table[(i + 1) * width + j + 1] as number) + 1
          : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
    }
  }
  let i = 0;
  let j = 0;
  while (i < midA.length || j < midB.length) {
    if (i < midA.length && j < midB.length && midA[i]?.key === midB[j]?.key) {
      if (!same(midA[i], midB[j])) {
        return undefined;
      }
      i++;
      j++;
    } else if (
      i < midA.length &&
      (j === midB.length ||
        (table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number))
    ) {
      ops.push({ op: "-", token: midA[i++] as Token });
    } else {
      ops.push({ op: "+", token: midB[j++] as Token });
    }
  }
  for (let k = 0; k < tail; k++) {
    if (!same(a[a.length - tail + k], b[b.length - tail + k])) {
      return undefined;
    }
  }
  return ops;
};
interface Run {
  op: Op["op"];
  words: string[];
}
interface Block {
  indent: string;
  runs: Run[];
}
const renderBlock = ({ indent, runs }: Block): string => {
  if (runs.length === 0) {
    return NBSP;
  }
  const side = (skip: Op["op"]) =>
    runs
      .filter((run) => run.op !== skip)
      .map((run) => run.words.join(" "))
      .join(" ").length;
  const shorten =
    runs.some((run) => run.op !== "=") && Math.max(side("+"), side("-")) > CONTEXT_LIMIT;
  const parts = runs.map((run, index) => {
    const text = run.words.join(" ");
    if (run.op === "-") {
      return `~~${escapeInline(text)}~~`;
    }
    if (run.op === "+") {
      return `**${escapeInline(text)}**`;
    }
    if (!shorten) {
      return escapeInline(text);
    }
    return escapeInline(
      index === 0 ? keepTail(text) : index === runs.length - 1 ? keepHead(text) : keepEnds(text),
    );
  });
  if (runs[0]?.op === "=") {
    parts[0] = escapeLineStart(parts[0] as string);
  }
  return NBSP.repeat(indent.length) + parts.join(" ");
};
// The prose view: one wrapping Markdown paragraph per block, the changed words struck out
// (removed) and in bold (added), the rest as context. Undefined when the change cannot be shown
// that way: nothing but whitespace differs, a block is added or removed, or it is too large.
const proseView = (before: string, after: string): string | undefined => {
  const ops = diffTokens(tokenize(before), tokenize(after));
  if (!ops) {
    return undefined;
  }
  const blocks: Block[] = [];
  for (const { op, token } of ops) {
    if (token.indent !== undefined) {
      if (op !== "=") {
        return undefined;
      }
      blocks.push({ indent: token.indent, runs: [] });
      continue;
    }
    const runs = blocks.at(-1)?.runs;
    if (!runs) {
      return undefined;
    }
    const last = runs.at(-1);
    if (last?.op === op) {
      last.words.push(token.word);
    } else {
      runs.push({ op, words: [token.word] });
    }
  }
  if (!blocks.some((block) => block.runs.some((run) => run.op !== "="))) {
    return undefined;
  }
  return blocks.map(renderBlock).join("\n\n");
};
// The text the extension shows for a suggestion; an agent never hand-writes it. The change is
// marked word by word across the whole suggestion, so re-wrapping a paragraph marks nothing;
// otherwise (and for a deletion, or text that is only whitespace) it is a fenced `diff` block.
// Document text never reaches the output as live Markdown or HTML.
export const renderSuggestion = (suggestion: Suggestion, stale: boolean): string => {
  const prose =
    suggestion.before.trim() === "" || suggestion.after.trim() === ""
      ? undefined
      : proseView(suggestion.before, suggestion.after);
  let shown = prose;
  if (shown === undefined) {
    const before = lines(suggestion.before);
    const after = lines(suggestion.after);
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
// replacement is returned as data and never goes through a replace pattern. The text is compared
// line by line with a Knuth-Morris-Pratt scan, so the work is linear in the document plus
// `before`. A deletion takes the line break with the lines (the break before them when they end
// the file), so no blank line is left; the preview document is built from the same range.
export const locateSuggestion = (
  text: string,
  suggestion: Suggestion,
  line: number,
): SuggestionMatch | undefined => {
  const crlf = text.includes("\r\n");
  const eol = crlf ? "\r\n" : "\n";
  const wanted = lines(suggestion.before);
  const raw = text.split("\n");
  // In a CRLF document a line break is CR LF: the CR belongs to the break, so it is dropped from
  // the line when a LF follows. Every line of a match but the last must end in that break.
  const starts: number[] = [];
  const cores: string[] = [];
  const broken: number[] = [0];
  let offset = 0;
  for (const [index, row] of raw.entries()) {
    const hasBreak = crlf && index < raw.length - 1 && row.endsWith("\r");
    starts.push(offset);
    cores.push(hasBreak ? row.slice(0, -1) : row);
    broken.push((broken[index] as number) + (crlf && !hasBreak ? 1 : 0));
    offset += row.length + 1;
  }
  const fail = [0];
  for (let i = 1, k = 0; i < wanted.length; i++) {
    while (k > 0 && wanted[i] !== wanted[k]) {
      k = fail[k - 1] as number;
    }
    k += wanted[i] === wanted[k] ? 1 : 0;
    fail.push(k);
  }
  let best: { start: number; distance: number } | undefined;
  for (let i = 0, k = 0; i < cores.length; i++) {
    while (k > 0 && cores[i] !== wanted[k]) {
      k = fail[k - 1] as number;
    }
    k += cores[i] === wanted[k] ? 1 : 0;
    if (k < wanted.length) {
      continue;
    }
    k = fail[k - 1] as number;
    const first = i - wanted.length + 1;
    if ((broken[i] as number) - (broken[first] as number) > 0) {
      continue;
    }
    const distance = Math.abs(first - line);
    if (!best || distance < best.distance) {
      best = { start: starts[first] as number, distance };
    }
  }
  if (!best) {
    return undefined;
  }
  let start = best.start;
  let end = start + wanted.join(eol).length;
  if (suggestion.after === "") {
    if (end < text.length) {
      end += text.startsWith("\r\n", end) ? 2 : 1;
    } else if (start > 0) {
      start -= text.startsWith("\r\n", start - 2) ? 2 : 1;
    }
  }
  return { start, end, after: lines(suggestion.after).join(eol) };
};
