import { findPattern, type FindOptions } from "@getpaseo/protocol/search/find-text";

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

/** Strength of a search mark's tint at full opacity; the marked text keeps its own color. */
const MARK_ALPHA = 0.45;

/** A search mark's tint from a `#rrggbb` theme color; any other color form is used as it is. */
export function findMarkBackground(color: string, opacity: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  const alpha = Math.round(Math.max(0, Math.min(1, opacity)) * MARK_ALPHA * 255);
  return `${color}${alpha.toString(16).padStart(2, "0")}`;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
/** Spans a `==` inside would show literally or break: code spans, link targets, autolinks, HTML. */
const PROTECTED_INLINE = /(`+)[^`]*?\1|\]\([^)]*\)|<[^>\s]+>/g;

function overlaps(range: TextMarkRange, spans: readonly TextMarkRange[]): boolean {
  return spans.some((span) => range.start < span.end && span.start < range.end);
}

/** Marks lines of prose with no blank line between them. */
function markProse(prose: string, needle: string, options?: FindOptions): string {
  const ranges = findTextMarks(prose, needle, options);
  if (ranges.length === 0) return prose;
  const spans = Array.from(prose.matchAll(PROTECTED_INLINE), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  let marked = "";
  let at = 0;
  for (const range of ranges) {
    if (overlaps(range, spans)) continue;
    // Words may continue on the next line of the paragraph; each line gets its own mark.
    const words = prose.slice(range.start, range.end).replace(/\s*\n\s*/g, "==$&==");
    marked += `${prose.slice(at, range.start)}==${words}==`;
    at = range.end;
  }
  return marked + prose.slice(at);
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
