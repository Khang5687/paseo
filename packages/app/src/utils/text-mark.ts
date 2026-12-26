import { findPattern, type FindOptions } from "@getpaseo/protocol/search/find-text";
import { hexColorWithAlpha } from "@/utils/color";

export interface TextMarkRange {
  start: number;
  end: number;
}

/** Where Find finds `needle` in `text`: in order and never overlapping. */
export function findTextMarks(
  text: string,
  needle: string,
  options?: FindOptions,
): TextMarkRange[] {
  const pattern = findPattern(needle, options);
  if (!pattern) return [];
  const ranges: TextMarkRange[] = [];
  for (const match of text.matchAll(pattern)) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

/** From here on a fading mark is so thin that the text reads better in its own color. */
const OWN_INK_BELOW = 0.8;

/** How a phone draws found words: as web's mark does, in the same two theme colors. */
export function findMarkStyle(
  colors: { statusWarning: string; surface0: string },
  opacity: number,
): { backgroundColor: string; color?: string } {
  const backgroundColor = hexColorWithAlpha(colors.statusWarning, opacity);
  return opacity < OWN_INK_BELOW
    ? { backgroundColor }
    : { backgroundColor, color: colors.surface0 };
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
/**
 * Spans a `==` inside would show literally or break: code spans, math, pictures, link targets,
 * autolinks, HTML, entities, escapes, and the signs that make text bold, a link, a list or a table.
 */
const PROTECTED_INLINE = new RegExp(
  [
    /(`+)[^`]*?\1/,
    /\$(?=\S)[^$\n]*[^\s$]\$/,
    /!\[[^\]\n]*\]\([^)]*\)/,
    /\]\([^)]*\)/,
    /<[^>\s]+>/,
    /&#?\w+;/,
    /\\\*{2,}[^\n*]*\**/,
    /\\./,
    /\[(?=[^\n]*\]\()/,
    // A file pattern such as `*.ts` is text.
    /\*{2,}|\*(?!\.\w)/,
    /~~+/,
    /(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/u,
    /\|/,
    /(?<=^|\n)\s*(?:(?:[-*+>]|#{1,6}|\d{1,9}[.)])\s+)+(?:\[[ xX]\]\s)?/,
  ]
    .map((span) => span.source)
    .join("|"),
  "gu",
);

function overlaps(range: TextMarkRange, spans: readonly TextMarkRange[]): boolean {
  return spans.some((span) => range.start < span.end && span.start < range.end);
}

/** An `=` right at the end of a mark would count as part of its `==`. */
function touchesEquals(text: string, { start, end }: TextMarkRange): boolean {
  return [start - 1, start, end - 1, end].some((at) => text[at] === "=");
}

/**
 * Bold text, links and bare addresses on one line. The phone's Markdown engine gives their words
 * their own color, also on a mark inside them, where it cannot be read. Only a mark around them
 * wins.
 */
const COLORED_INLINE =
  /(?<![*_])(\*{2,3}|__)(?=[^\s*_])([^\n]*?[^\s*_])\1(?![*_])|(?<!\\)\[([^[\]\n]+)\](\([^()\s]*\))|(?<![<(])(https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]*_~])/g;
/** Text with other Markdown in it, which a cut could break. */
const NESTED_INLINE = /[*_~`=<>[\]\\]/;

/** Puts the marks around bold text or a link: around the found words, or all of it if it nests. */
function markColored(match: RegExpExecArray, ranges: readonly TextMarkRange[]): string {
  const [whole, strong, strongText, linkText, target, address] = match;
  if (address) return `==<${address}>==`;
  const inner = strongText ?? linkText;
  if (strong === "__" || NESTED_INLINE.test(inner)) return `==${whole}==`;
  const open = strong ?? "[";
  const close = strong ?? `]${target}`;
  // Bold text may not begin or end with a space.
  const wrap = (text: string) =>
    text.trim()
      ? text.replace(/^(\s*)(.*?)(\s*)$/, (_, a, b, c) => a + open + b + close + c)
      : text;
  let marked = "";
  let at = 0;
  for (const range of ranges) {
    const start = range.start - match.index - open.length;
    const end = range.end - match.index - open.length;
    marked += `${wrap(inner.slice(at, start))}==${open}${inner.slice(start, end)}${close}==`;
    at = end;
  }
  return marked + wrap(inner.slice(at));
}

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

/** How many `_` inside a word start at `at`, or end before it. Beside a `==` they would turn italic. */
function underscoresInWord(text: string, at: number, step: 1 | -1): number {
  let next = step === 1 ? at : at - 1;
  const first = next;
  while (text[next] === "_") next += step;
  const isInWord = [text[next], text[first - step]].every((side) =>
    WORD_CHARACTER.test(side ?? ""),
  );
  return isInWord ? Math.abs(next - first) : 0;
}

/** Marks lines of prose with no blank line between them. */
function markProse(prose: string, needle: string, options?: FindOptions): string {
  const found = findTextMarks(prose, needle, options);
  if (found.length === 0) return prose;
  const spans = Array.from(prose.matchAll(PROTECTED_INLINE), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const ranges = found.filter((range) => !overlaps(range, spans) && !touchesEquals(prose, range));
  let marked = "";
  let at = 0;
  const markWords = (until: number, words: readonly TextMarkRange[]) => {
    for (const range of words) {
      // Words may continue on the next line of the paragraph; each line gets its own mark.
      const text = prose.slice(range.start, range.end).replace(/\s*\n\s*/g, "==$&==");
      const start = Math.max(at, range.start - underscoresInWord(prose, range.start, -1));
      const end = range.end + underscoresInWord(prose, range.end, 1);
      const escaped = (from: number, to: number) => "\\_".repeat(to - from);
      marked += prose.slice(at, start) + escaped(start, range.start);
      marked += `==${text}==${escaped(range.end, end)}`;
      at = end;
    }
    marked += prose.slice(at, until);
    at = until;
  };
  let next = 0;
  for (const match of prose.matchAll(COLORED_INLINE)) {
    const end = match.index + match[0].length;
    const isInside = (range: TextMarkRange) => range.start >= match.index && range.end <= end;
    const first = ranges.findIndex((range, index) => index >= next && isInside(range));
    if (first < 0) continue;
    let last = first;
    while (last < ranges.length && isInside(ranges[last])) last += 1;
    markWords(match.index, ranges.slice(next, first));
    marked += markColored(match, ranges.slice(first, last));
    at = end;
    next = last;
  }
  markWords(prose.length, ranges.slice(next));
  return marked;
}

/**
 * Wraps every occurrence of `needle` in `==` so the Markdown engine draws it as a highlight.
 * Code blocks, code spans, link targets and autolinks are left alone: a mark there would show
 * its `==` or break the link. Render the result with the highlight flag on.
 */
export function markMarkdownSource(
  markdown: string,
  needle: string,
  options?: FindOptions,
): string {
  if (!needle.trim() || needle.includes("==")) return markdown;
  let fence: string | null = null;
  const marked: string[] = [];
  let prose: string[] = [];
  const endProse = () => {
    if (prose.length > 0) marked.push(markProse(prose.join("\n"), needle, options));
    prose = [];
  };
  for (const line of markdown.split("\n")) {
    const opener = FENCE_OPEN.exec(line)?.[1];
    if (!fence && !opener && line.trim()) {
      prose.push(line);
      continue;
    }
    endProse();
    marked.push(line);
    if (!opener) continue;
    if (!fence) fence = opener;
    else if (opener[0] === fence[0] && opener.length >= fence.length) fence = null;
  }
  endProse();
  return marked.join("\n");
}
