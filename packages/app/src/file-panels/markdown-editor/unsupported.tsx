import type { LiveMarkdownViewProps } from "./types";

/** No live editor on this target: the Markdown panel keeps its read-only Preview. */
export const LIVE_MARKDOWN_EDITOR_SUPPORTED: boolean = false;

export function LiveMarkdownView(_props: LiveMarkdownViewProps) {
  return null;
}
