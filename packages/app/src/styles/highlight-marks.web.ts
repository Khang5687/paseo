/** One owner's words in a page-wide CSS highlight. Several can mark under the same name. */
export interface HighlightMark {
  /** Marks these words in place of the ones it marked before. */
  set(ranges: readonly Range[]): void;
  clear(): void;
}

export function supportsHighlights(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
}

/**
 * Puts `::highlight()` rules in the page, once per id. Chromium styles every element of the page
 * again when such a rule comes or goes, about 100 ms with a long sidebar, so a chat must not carry
 * its own: name the highlight after what it means and give each chat a mark.
 */
export function installHighlightRules(id: string, css: string): void {
  if (document.getElementById(id)) return;
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.append(style);
}

export function createHighlightMark(name: string, priority = 0): HighlightMark {
  let marked: readonly Range[] = [];
  const set = (ranges: readonly Range[]) => {
    if (!supportsHighlights()) return;
    let highlight = CSS.highlights.get(name);
    if (!highlight) {
      if (ranges.length === 0) return;
      highlight = new Highlight();
      highlight.priority = priority;
      CSS.highlights.set(name, highlight);
    }
    for (const range of marked) highlight.delete(range);
    for (const range of ranges) highlight.add(range);
    marked = ranges;
    if (highlight.size === 0) CSS.highlights.delete(name);
  };
  return { set, clear: () => set([]) };
}
