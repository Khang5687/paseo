export interface TextMarkRange {
  start: number;
  end: number;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Where `needle` appears in `text`, ignoring case: in order and never overlapping. */
export function findTextMarks(text: string, needle: string): TextMarkRange[] {
  const word = needle.trim();
  if (!word) return [];
  const ranges: TextMarkRange[] = [];
  for (const match of text.matchAll(new RegExp(escapeRegExp(word), "giu"))) {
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

/**
 * Wraps every occurrence of `needle` in `==` so the Markdown engine draws it as a highlight.
 * Code blocks, code spans, link targets and autolinks are left alone: a mark there would show
 * its `==` or break the link. Render the result with the highlight flag on.
 */
export function markMarkdownSource(markdown: string, needle: string): string {
  const word = needle.trim();
  if (!word || word.includes("==") || word.includes("\n")) return markdown;
  let fence: string | null = null;
  return markdown
    .split("\n")
    .map((line) => {
      const opener = FENCE_OPEN.exec(line)?.[1];
      if (fence) {
        if (opener && opener[0] === fence[0] && opener.length >= fence.length) fence = null;
        return line;
      }
      if (opener) {
        fence = opener;
        return line;
      }
      const ranges = findTextMarks(line, word);
      if (ranges.length === 0) return line;
      const spans = Array.from(line.matchAll(PROTECTED_INLINE), (match) => ({
        start: match.index,
        end: match.index + match[0].length,
      }));
      let marked = "";
      let at = 0;
      for (const range of ranges) {
        if (overlaps(range, spans)) continue;
        marked += `${line.slice(at, range.start)}==${line.slice(range.start, range.end)}==`;
        at = range.end;
      }
      return marked + line.slice(at);
    })
    .join("\n");
}
