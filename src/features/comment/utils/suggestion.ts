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
  // A loop, not Math.max(...runs): a spread of a huge number of runs overflows the call stack.
  let longest = 0;
  for (const run of content.match(/`+/g) ?? []) {
    longest = Math.max(longest, run.length);
  }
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

// A word, or the start of a block. `key` is what is compared. A block start carries its
// indentation in `indent`, which makes an indent change a difference in structure.
interface Token {
  key: string;
  word: string;
  indent?: string;
}
// Whitespace the word view can show is a single space and a line break, nothing else: a tab, a
// carriage return, a Unicode space or line separator and a zero-width or other invisible character
// are all refused here, and so are a run of spaces, a trailing space (a hard break) and a
// backslash at the end of a line. Indentation at the start of a line is structure, and is kept.
const ODD_CHARACTER = /[^\S ]|[\p{Cc}\p{Cf}ᅟᅠㅤ⠀ﾠ]/u;
const plainSpacing = (text: string) =>
  text.split("\n").every((line) => !ODD_CHARACTER.test(line) && !/ $|\S {2,}|\\$/.test(line));
// Lines that stand alone: headings, block quotes, HTML, link definitions, table rows, thematic
// breaks (three or more of one of - * _, spaces allowed between), and setext underlines of any
// length (= or - alone on the line).
const OWN_LINE = /^(?:#{1,6}(?:\s|$)|>|<|\[[^\]]*\]:|(?:([-*_])(?:\s*\1){2,}|=+|-+)\s*$)|\|/;
// A `key: value` line stands alone (front matter) only where no paragraph or list item is open.
const KEY_LINE = /^[A-Za-z_][\w.-]*:(?:\s|$)/;
const LIST_MARKER = /^([-*+]|\d+[.)])(?:\s|$)/;
const FENCE_OPEN = /^(`{3,}|~{3,})/;
// A fence is read through any block-quote and list markers in front of it (`> `, `- `, `1. `,
// repeated), so a fence opened on a marker line is still a fence. Lenient reading: any indentation.
// Strict reading (CommonMark): markers up to three spaces in, one space after each, and the fence
// itself indented at most three spaces. The sticky scan is linear in the line.
const BOX_LENIENT = /\s*(?:>|[-*+]|\d+[.)])\s*/y;
const BOX_STRICT = / {0,3}(?:>|[-*+]|\d+[.)])(?: |$)/y;
const withoutBoxes = (line: string, strict: boolean): string => {
  const box = strict ? BOX_STRICT : BOX_LENIENT;
  let at = 0;
  for (;;) {
    box.lastIndex = at;
    const found = box.exec(line);
    if (found === null) {
      return strict ? line.slice(at) : line.slice(at).trimStart();
    }
    at += found[0].length;
  }
};
interface Line {
  indent: string;
  content: string;
  // True when the line is a soft-wrapped continuation of the line before it: the only thing the
  // word view may swallow.
  join: boolean;
}
// Which lines continue the one before. Consecutive prose lines at no indent are one paragraph; a
// list item takes the lines indented to its content, and no others; every other line (fenced
// code, a heading, a table row, front matter, anything indented) is a block of its own.
const classify = (text: string): Line[] => {
  const out: Line[] = [];
  let open: "prose" | number | undefined;
  let fence: string | undefined;
  // Split on line feeds only: a carriage return is refused before this runs, and if one gets
  // through, the integrity check must see it as text, not as a break.
  for (const line of text.split("\n")) {
    const content = line.trimStart();
    const indent = line.slice(0, line.length - content.length);
    const unboxed = withoutBoxes(line, false);
    if (fence !== undefined) {
      out.push({ indent, content, join: false });
      if (new RegExp(`^${fence[0]}{${fence.length},}\\s*$`).test(unboxed)) {
        fence = undefined;
      }
      continue;
    }
    const opener = FENCE_OPEN.exec(unboxed);
    const marker = LIST_MARKER.exec(content);
    const own =
      content === "" ||
      opener !== null ||
      OWN_LINE.test(content) ||
      (open === undefined && KEY_LINE.test(content));
    const join =
      open !== undefined &&
      !own &&
      !marker &&
      (open === "prose" ? indent === "" : indent.length === open);
    out.push({ indent, content, join });
    if (join) {
      continue;
    }
    fence = opener?.[1];
    open = own
      ? undefined
      : marker
        ? indent.length + (marker[1] as string).length + 1
        : indent === ""
          ? "prose"
          : undefined;
  }
  return out;
};
// The text with only its soft wraps normalised: each continuation line joined to the one before
// by a single space. Nothing else about it changes.
const normaliseWraps = (text: string): string => {
  const out: string[] = [];
  for (const { indent, content, join } of classify(text)) {
    if (join) {
      out[out.length - 1] += ` ${content}`;
    } else {
      out.push(indent + content);
    }
  }
  return out.join("\n");
};
const tokenize = (text: string): Token[] => {
  const out: Token[] = [];
  for (const { indent, content, join } of classify(text)) {
    if (!join) {
      out.push({ key: `b${indent}`, word: "", indent });
    }
    for (const word of content.match(/\S+/g) ?? []) {
      out.push({ key: `w${word}`, word });
    }
  }
  return out;
};
interface Op {
  op: "=" | "-" | "+";
  token: Token;
}
// The shortest edit between two token runs (longest common subsequence), deletions before
// additions. Undefined when the runs are too large to compare.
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
  const ops: Op[] = b.slice(0, head).map((token) => ({ op: "=", token }));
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
      ops.push({ op: "=", token: midB[j] as Token });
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
  for (const token of b.slice(b.length - tail)) {
    ops.push({ op: "=", token });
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
// An unchanged stretch this short between two changes is folded into them, so a heavy rewrite
// reads as one struck-out and one bold span instead of a scatter of marks.
const FOLD_WORDS = 2;
type Segment =
  | { kind: "same"; words: string[] }
  | { kind: "change"; removed: string[]; added: string[] };
const toRuns = (items: { op: Op["op"]; word: string }[]): Run[] => {
  const segments: Segment[] = [];
  for (const { op, word } of items) {
    const last = segments.at(-1);
    if (op === "=") {
      if (last?.kind === "same") {
        last.words.push(word);
      } else {
        segments.push({ kind: "same", words: [word] });
      }
    } else if (last?.kind === "change") {
      (op === "-" ? last.removed : last.added).push(word);
    } else {
      segments.push({
        kind: "change",
        removed: op === "-" ? [word] : [],
        added: op === "+" ? [word] : [],
      });
    }
  }
  const folded: Segment[] = [];
  for (const segment of segments) {
    const between = folded.at(-1);
    const previous = folded.at(-2);
    if (
      segment.kind === "change" &&
      between?.kind === "same" &&
      between.words.length <= FOLD_WORDS &&
      previous?.kind === "change"
    ) {
      folded.pop();
      previous.removed.push(...between.words, ...segment.removed);
      previous.added.push(...between.words, ...segment.added);
    } else {
      folded.push(segment);
    }
  }
  return folded.flatMap((segment): Run[] =>
    segment.kind === "same"
      ? [{ op: "=", words: segment.words }]
      : [
          ...(segment.removed.length ? [{ op: "-" as const, words: segment.removed }] : []),
          ...(segment.added.length ? [{ op: "+" as const, words: segment.added }] : []),
        ],
  );
};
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
// One side of the word view put back together: the unchanged words and those of the other kind
// than `skip`, each block on its own line.
const rebuild = (blocks: Block[], skip: Op["op"]) =>
  blocks
    .map(({ indent, runs }) =>
      // A blank line is drawn as a bare non-breaking space; any other block with its indentation as
      // one space for each character of it.
      runs.length === 0
        ? ""
        : " ".repeat(indent.length) +
          runs
            .filter((run) => run.op !== skip)
            .flatMap((run) => run.words)
            .join(" "),
    )
    .join("\n");
// The word view: one wrapping Markdown paragraph per block, the changed words struck out
// (removed) and in bold (added), the rest as context. It is used only when it loses nothing:
// undefined when nothing but a soft wrap differs, a block is added or removed, it is too large, or
// either side, rebuilt from the view's own runs, is not the real text apart from its soft wraps.
const wordView = (before: string, after: string): string | undefined => {
  if (!plainSpacing(before) || !plainSpacing(after)) {
    return undefined;
  }
  const ops = diffTokens(tokenize(before), tokenize(after));
  if (!ops) {
    return undefined;
  }
  const items: { indent: string; ops: { op: Op["op"]; word: string }[] }[] = [];
  for (const { op, token } of ops) {
    if (token.indent !== undefined) {
      if (op !== "=") {
        return undefined;
      }
      items.push({ indent: token.indent, ops: [] });
      continue;
    }
    const block = items.at(-1);
    if (!block) {
      return undefined;
    }
    block.ops.push({ op, word: token.word });
  }
  const blocks = items.map(({ indent, ops: words }) => ({ indent, runs: toRuns(words) }));
  if (!blocks.some((block) => block.runs.some((run) => run.op !== "="))) {
    return undefined;
  }
  // The one integrity check: what the view claims to remove and keep is the real before, and
  // what it claims to add and keep is the real after, apart from soft wraps.
  if (
    rebuild(blocks, "+") !== normaliseWraps(before) ||
    rebuild(blocks, "-") !== normaliseWraps(after)
  ) {
    return undefined;
  }
  return blocks.map(renderBlock).join("\n\n");
};
// The fenced diff: removed lines with `- `, added lines with `+ `, and the lines the two share at
// the start and the end as context, with a two-space prefix. A deletion shows no context.
const fencedDiff = ({ before, after }: Suggestion): string => {
  const old = lines(before);
  const next = after === "" ? [] : lines(after);
  let head = 0;
  while (head < old.length && head < next.length && old[head] === next[head]) {
    head++;
  }
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < next.length - head &&
    old[old.length - 1 - tail] === next[next.length - 1 - tail]
  ) {
    tail++;
  }
  const body = [
    ...old.slice(0, head).map((line) => `  ${line}`),
    ...old.slice(head, old.length - tail).map((line) => `- ${line}`),
    ...next.slice(head, next.length - tail).map((line) => `+ ${line}`),
    ...old.slice(old.length - tail).map((line) => `  ${line}`),
  ].join("\n");
  const fence = fenceFor(body);
  return `${fence}diff\n${body}\n${fence}`;
};
export const withStale = (shown: string, stale: boolean): string =>
  stale ? `${shown}\n\n${STALE_NOTE}` : shown;
// The text the extension shows for a suggestion; an agent never hand-writes it. For a Markdown
// document (`inCode` false: see `suggestionInCode`), and only when it loses nothing, the change is marked word by word across the whole
// suggestion, so re-wrapping a paragraph marks nothing. Every other document, and every
// suggestion the word view cannot show without loss (or a deletion, or text that is only
// whitespace), gets a fenced `diff` block. Document text never reaches the output as live
// Markdown or HTML.
export const renderSuggestion = (
  suggestion: Suggestion,
  stale: boolean,
  language: string | undefined,
  inCode = false,
): string => {
  const words =
    language !== "markdown" ||
    inCode ||
    suggestion.before.trim() === "" ||
    suggestion.after.trim() === ""
      ? undefined
      : wordView(suggestion.before, suggestion.after);
  return withStale(words ?? fencedDiff(suggestion), stale);
};
interface Scan {
  eol: string;
  starts: number[];
  wanted: string[];
  // The line index each whole-line occurrence of `before` starts on.
  firsts: number[];
}
// Every whole-line occurrence of `before` in `text`. The text is compared line by line with a
// Knuth-Morris-Pratt scan, so the work is linear in the document plus `before`.
const scan = (text: string, suggestion: Suggestion): Scan => {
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
  const firsts: number[] = [];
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
    firsts.push(first);
  }
  return { eol, starts, wanted, firsts };
};
const STRICT_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// Marks the fenced lines of `rows` from `first` on, under one reading of what a fence is: with
// list and quote markers stripped before the test (`strip`) or kept, and strict or lenient.
const markFences = (
  rows: string[],
  first: number,
  strict: boolean,
  strip: boolean,
  marked: boolean[],
) => {
  let fence: string | undefined;
  for (let index = first; index < rows.length; index++) {
    const row = rows[index] as string;
    const content = strip ? withoutBoxes(row, strict) : strict ? row : row.trimStart();
    if (fence === undefined) {
      const opener = strict ? STRICT_OPEN.exec(content) : FENCE_OPEN.exec(content);
      const open = opener?.[1];
      // A backtick fence's info string holds no backtick: ```` ```a``` ```` is inline code.
      if (open !== undefined && !(strict && open[0] === "`" && opener?.[2]?.includes("`"))) {
        fence = open;
        marked[index] = true;
      }
    } else {
      marked[index] = true;
      const closer = new RegExp(`^${strict ? " {0,3}" : ""}${fence[0]}{${fence.length},}\\s*$`);
      if (closer.test(content)) {
        fence = undefined;
      }
    }
  }
};
// The lines of a document that are code or front matter. Code errs towards marking: a line
// wrongly marked only costs the word view (the plain before-and-after block is always correct).
// Detection is not a Markdown parser, so it marks the union of several readings of the fences:
// {list and quote markers stripped, kept} x {lenient (any indentation, any info string), strict
// (CommonMark)}, each from the start of the document and from after the front matter, the fence
// lines included, to the end of the document when unclosed. Some shapes are still misread (a fence
// left unclosed inside a list item, for one); Show Suggestion Diff always shows the true change. Front matter is `---` or `+++` on the first line that is not blank (after an optional
// byte-order mark) to the same marker (`...` also closes YAML) on a later line; not front matter
// when never closed. Lines are split as `scan` splits them.
const codeLines = (text: string): boolean[] => {
  const rows = text.split("\n").map((row) => row.replace(/\r$/, ""));
  const marked: boolean[] = rows.map(() => false);
  const top = rows.findIndex((row) => row.replace(/^\uFEFF/, "").trim() !== "");
  const front = /^(---|\+\+\+)\s*$/.exec((rows[top] ?? "").replace(/^\uFEFF/, ""))?.[1];
  const close =
    front === undefined
      ? -1
      : rows.findIndex(
          (row, i) =>
            i > top && (row.trimEnd() === front || (front === "---" && row.trimEnd() === "...")),
        );
  for (let i = 0; i <= close; i++) {
    marked[i] = true;
  }
  for (const first of [0, close + 1]) {
    for (const strip of [true, false]) {
      markFences(rows, first, false, strip, marked);
      markFences(rows, first, true, strip, marked);
    }
  }
  return marked;
};
// True when any whole-line occurrence of `before` starts, ends or runs through a line of a fenced
// code block or of front matter. The word view reads each line as prose, which a code block is not,
// and the renderer sees only the suggestion's lines, so the provider asks this of the document. It
// takes every occurrence, not the one Apply would pick, so what is shown can never differ from
// where the edit lands. An occurrence that is not found is not code: a stale suggestion is not
// reclassified.
export const suggestionInCode = (text: string, suggestion: Suggestion): boolean => {
  const { firsts, wanted } = scan(text, suggestion);
  if (firsts.length === 0) {
    return false;
  }
  const marked = codeLines(text);
  // Prefix counts, so a match of any length is tested in one step.
  const before = [0];
  for (const line of marked) {
    before.push((before.at(-1) as number) + (line ? 1 : 0));
  }
  return firsts.some(
    (first) => (before[first + wanted.length] as number) - (before[first] as number) > 0,
  );
};
// Where to apply a suggestion: the whole-line occurrence of `before` nearest `line` (0-based),
// the earlier one on a tie. `after` comes back in the document's own line endings. The
// replacement is returned as data and never goes through a replace pattern. A deletion takes the
// line break with the lines (the break before them when they end the file), so no blank line is
// left; the preview document is built from the same range.
export const locateSuggestion = (
  text: string,
  suggestion: Suggestion,
  line: number,
): SuggestionMatch | undefined => {
  const { eol, starts, wanted, firsts } = scan(text, suggestion);
  let best: { start: number; distance: number } | undefined;
  for (const first of firsts) {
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
