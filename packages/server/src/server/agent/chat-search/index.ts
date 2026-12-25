import MarkdownIt from "markdown-it";
import { setImmediate } from "node:timers/promises";
import {
  countFindMatches,
  findPattern,
  renderedTextBlocks,
} from "@getpaseo/protocol/search/find-text";
import type { AgentTimelineRow } from "../agent-timeline-store-types.js";
import { projectTimelineRows } from "../timeline-projection.js";

const markdown = new MarkdownIt({ html: false });
/** A location is about 40 bytes, so the longest chats still answer in one page. */
const PAGE_SIZE = 5000;

export interface SearchLocation {
  seq: number;
  role: "user" | "assistant";
  count: number;
}

export interface SearchPage {
  locations: SearchLocation[];
  nextCursor: number | null;
}

// Discovery is deliberately approximate. Only the client can verify displayed text, so
// `count` estimates rendered occurrences and the client replaces it with the rendered
// count once the message is on screen.
export function searchableBlocks(text: string): string[] {
  return renderedTextBlocks(markdown.parse(text, {}));
}

export function countBlockMatches(blocks: readonly string[], pattern: RegExp): number {
  return blocks.reduce((sum, block) => sum + countFindMatches(block, pattern), 0);
}

/** Collects the matching messages after `cursor`, given in history order, up to one page. */
export class SearchPageBuilder {
  private readonly locations: SearchLocation[] = [];

  constructor(private readonly cursor: number) {}

  /** False once the page is full; the message then starts the next one. */
  add(seq: number, role: SearchLocation["role"], count: number): boolean {
    if (seq <= this.cursor || count === 0) return true;
    if (this.locations.length === PAGE_SIZE) return false;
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

/**
 * Finds in a chat by reading all of its rows and parsing every reply. The slow road, for a host
 * whose message index did not open; `MessageSearch.findInChat` answers the same from the index.
 */
export async function searchTimeline(input: {
  rows: readonly AgentTimelineRow[];
  query: string;
  cursor?: number;
  anyAccent?: boolean;
}): Promise<SearchPage> {
  const cursor = input.cursor ?? 0;
  const pattern = findPattern(input.query, { anyAccent: input.anyAccent });
  if (!pattern) return { locations: [], nextCursor: null };
  const builder = new SearchPageBuilder(cursor);
  let lastYield = performance.now();
  for (const entry of projectTimelineRows({ rows: input.rows, mode: "projected" })) {
    if (entry.seqEnd <= cursor) continue;
    const item = entry.item;
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    const raw = item.text.replace(/\r/g, "");
    const user = item.type === "user_message";
    const count = countBlockMatches(user ? [raw] : searchableBlocks(raw), pattern);
    if (!builder.add(entry.seqEnd, user ? "user" : "assistant", count)) return builder.page(true);
    if (performance.now() - lastYield >= 8) {
      await setImmediate();
      lastYield = performance.now();
    }
  }
  return builder.page(false);
}
