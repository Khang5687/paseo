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

const STRENGTH = "--paseo-highlight-strength";
const TEXT_COLOR = "--paseo-highlight-text";

/** A `::highlight()` rule for words whose mark can fade, with `setHighlightStrength`. */
export function fadingHighlightRule(
  name: string,
  { backgroundColor, color }: { backgroundColor: string; color: string },
): string {
  return `::highlight(${name}) { background-color: color-mix(in srgb, ${backgroundColor} var(${STRENGTH}, 100%), transparent); color: var(${TEXT_COLOR}, ${color}); }`;
}

/**
 * Fades the marks inside this element, from 1 to 0, with the words in their own color; null brings
 * the marks back. The highlight is shared by every chat, so its rule must not change. A second rule
 * in `@scope` is no way out: Chromium keeps the faded color on those words after the rule is gone.
 */
export function setHighlightStrength(root: HTMLElement, strength: number | null): void {
  if (strength === null) {
    root.style.removeProperty(STRENGTH);
    root.style.removeProperty(TEXT_COLOR);
    return;
  }
  root.style.setProperty(STRENGTH, `${Math.round(strength * 100)}%`);
  root.style.setProperty(TEXT_COLOR, "currentcolor");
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
