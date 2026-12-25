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
/** Spans a `==` inside would show literally or break: code spans, link targets, autolinks, HTML. */
const PROTECTED_INLINE = /(`+)[^`]*?\1|\]\([^)]*\)|<[^>\s]+>/g;

function overlaps(range: TextMarkRange, spans: readonly TextMarkRange[]): boolean {
  return spans.some((span) => range.start < span.end && span.start < range.end);
}

/**
 * Bold text and links on one line. The phone's Markdown engine gives their words their own color,
 * also on a mark inside them, where it cannot be read. Only a mark around them wins.
 */
const COLORED_INLINE =
  /(?<![\\*_])(\*{2,3}|__)(?=[^\s*_])([^\n]*?[^\s*_])\1(?![*_])|(?<![\\!])\[([^[\]\n]+)\](\([^()\s]*\))/g;
/** Text with other Markdown in it, which a cut could break. */
const NESTED_INLINE = /[*_~`=<>[\]\\]/;

/** Puts the marks around bold text or a link: around the found words, or all of it if it nests. */
function markColored(match: RegExpExecArray, ranges: readonly TextMarkRange[]): string {
  const [whole, strong, strongText, linkText, target] = match;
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

/** Marks lines of prose with no blank line between them. */
function markProse(prose: string, needle: string, options?: FindOptions): string {
  const found = findTextMarks(prose, needle, options);
  if (found.length === 0) return prose;
  const spans = Array.from(prose.matchAll(PROTECTED_INLINE), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const ranges = found.filter((range) => !overlaps(range, spans));
  let marked = "";
  let at = 0;
  const markWords = (until: number, words: readonly TextMarkRange[]) => {
    for (const range of words) {
      // Words may continue on the next line of the paragraph; each line gets its own mark.
      const text = prose.slice(range.start, range.end).replace(/\s*\n\s*/g, "==$&==");
      marked += `${prose.slice(at, range.start)}==${text}==`;
      at = range.end;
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
