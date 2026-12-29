import MarkdownIt from "markdown-it";
import { countFindMatches, renderedTextBlocks } from "@getpaseo/protocol/search/find-text";
import type { ProjectedTimelineRow } from "../../timeline-projection.js";

const markdown = new MarkdownIt({ html: false });

/** A location is about 40 bytes, so the longest chats still answer in one page. */
export const TIMELINE_SEARCH_PAGE_SIZE = 5000;

export interface TimelineSearchLocation {
  seq: number;
  role: "user" | "assistant";
  count: number;
}

export interface SearchPage {
  locations: TimelineSearchLocation[];
  nextCursor: number | null;
}

// Discovery is deliberately approximate. Only the client can verify displayed text, so
// `count` estimates rendered occurrences and the client replaces it with the rendered
// count once the message is on screen.
export function searchableBlocks(text: string): string[] {
  return renderedTextBlocks(markdown.parse(text, {}));
}

/** Collects the matching messages after `cursor`, given in history order, up to one page. */
export class SearchPageBuilder {
  private readonly locations: TimelineSearchLocation[] = [];

  constructor(private readonly cursor: number) {}

  /** False once the page is full; the message then starts the next one. */
  add(seq: number, role: TimelineSearchLocation["role"], count: number): boolean {
    if (seq <= this.cursor || count === 0) return true;
    if (this.locations.length === TIMELINE_SEARCH_PAGE_SIZE) return false;
    this.locations.push({ seq, role, count });
    return true;
  }

  page(full: boolean): SearchPage {
    return {
      locations: this.locations,
      nextCursor: full ? this.locations.at(-1)!.seq : null,
    };
  }
}

/** The matches in one row, or null when it is not a user or assistant message or has none. */
export function matchTimelineSearchRow(
  entry: ProjectedTimelineRow,
  pattern: RegExp,
): TimelineSearchLocation | null {
  const item = entry.item;
  if (item.type !== "user_message" && item.type !== "assistant_message") return null;
  const raw = item.text.replace(/\r/g, "");
  const blocks = item.type === "assistant_message" ? searchableBlocks(raw) : [raw];
  const count = blocks.reduce((sum, block) => sum + countFindMatches(block, pattern), 0);
  if (!count) return null;
  return {
    seq: entry.seqEnd,
    role: item.type === "user_message" ? "user" : "assistant",
    count,
  };
}
