import type MarkdownIt from "markdown-it";
import { countFindMatches, renderedTextBlocks } from "@getpaseo/protocol/search/find-text";
import type { StreamItem } from "@/types/stream";
import { createMarkdownParser } from "@/utils/markdown-parser";

export type MessageItem = Extract<StreamItem, { kind: "user_message" | "assistant_message" }>;

export function isMessageItem(item: StreamItem): item is MessageItem {
  return item.kind === "user_message" || item.kind === "assistant_message";
}

let parser: MarkdownIt | undefined;
/** Parsing a reply is the slow part of a search, and every letter typed searches again. */
const blocksByMessage = new WeakMap<MessageItem, string[]>();

/** The text the host searches of the same message (`searchableBlocks` in the server's chat-search). */
function searchedBlocks(message: MessageItem): string[] {
  const known = blocksByMessage.get(message);
  if (known) return known;
  const text = message.text.replace(/\r/g, "");
  let blocks = [text];
  if (message.kind === "assistant_message") {
    parser ??= createMarkdownParser({ linkify: false });
    blocks = renderedTextBlocks(parser.parse(text, {}));
  }
  blocksByMessage.set(message, blocks);
  return blocks;
}

export function countMessageMatches(message: MessageItem, pattern: RegExp): number {
  return searchedBlocks(message).reduce((sum, block) => sum + countFindMatches(block, pattern), 0);
}
