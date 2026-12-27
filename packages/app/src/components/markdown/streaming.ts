import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import type { List, Nodes, Root } from "mdast";
import { findBlockMathSpans } from "./math";

export {
  createStreamingMarkdownStabilizer,
  PENDING_MARKDOWN_LINK,
  stabilizeStreamingMarkdown,
} from "./streaming-stabilize";

export interface StreamingMarkdownPart {
  text: string;
  /** The part starts with the next item of the list the part before it ends with. */
  continuesList: boolean;
}

export interface StreamingMarkdownSplit {
  /**
   * Closed blocks, which render the same whatever arrives later. Only the last part grows; a part
   * that reached `HEAD_PART_LENGTH` never changes again.
   */
  head: StreamingMarkdownPart[];
  /** The last block, or the last items of a long list, and the unfinished line. */
  tail: StreamingMarkdownPart;
}

// Each completed block re-renders the head part it lands in. Sealing parts at this length keeps
// that work bounded as the reply grows, with a few views for a long reply.
const HEAD_PART_LENGTH = 2000;

// The last block renders again with every word. A list that grows past this length hands its
// closed items over to the head.
const OPEN_LIST_LENGTH = 1000;

export type StreamingMarkdownParser = (completeLines: string) => Root;

const parseBlocks: StreamingMarkdownParser = (completeLines) =>
  fromMarkdown(completeLines, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  });

// HTML normalization needs the complete enclosing source, so HTML and every block after it
// stay in the tail.
function needsDocumentContext(node: Nodes): boolean {
  if (node.type === "html") return true;
  return "children" in node && node.children.some(needsDocumentContext);
}

// A definition can turn `[label]` anywhere in the message into a link, including in blocks that
// already closed. mdast only creates a reference for a label that is defined.
function hasDefinition(node: Nodes): boolean {
  if (node.type === "definition") return true;
  return "children" in node && node.children.some(hasDefinition);
}

/** The space under a code block, a quote or a table is dropped at the end of a part. */
function endsWithText(block: Nodes): boolean {
  if (block.type !== "list" && block.type !== "listItem") {
    return block.type === "paragraph" || block.type === "heading";
  }
  const last = block.children.at(-1);
  return last === undefined || endsWithText(last);
}

/**
 * The offset of the last item of `list` that starts at least `OPEN_LIST_LENGTH` after `from` or after
 * the item found before it, and follows an item that ends with text; never past `limit`. `from` when
 * there is none.
 *
 * Items count only while the ones after them would look the same as a list of their own. A list with
 * a blank line between its items has other spacing than its last item alone, and one that writes
 * every number as `1.` would start again at 1.
 */
function closedListItemsEnd(source: string, list: List, from: number, limit: number): number {
  let end = from;
  for (let index = 1; index < list.children.length; index++) {
    const previous = list.children[index - 1];
    const item = list.children[index];
    if (previous.spread || needsDocumentContext(previous)) break;
    if (item.position!.start.line !== previous.position!.end.line + 1) break;
    const start = item.position!.start.offset!;
    if (list.ordered && Number.parseInt(source.slice(start), 10) !== (list.start ?? 1) + index) {
      break;
    }
    const lineStart = source.lastIndexOf("\n", start - 1) + 1;
    if (lineStart > limit) break;
    if (lineStart - end >= OPEN_LIST_LENGTH && endsWithText(previous)) end = lineStart;
  }
  return end;
}

/**
 * Splits one growing message into head parts that stay fixed and a tail that changes with each
 * reveal frame. Create one per streaming message.
 *
 * Only completed lines can close a block, so the boundary moves when a line completes. Blocks
 * before the boundary are closed and need no document context, so each line parses only the
 * source after the boundary, and the work per line stays bounded by the last block. A message with
 * a link definition renders as one document, the way it will when it completes.
 */
export function createStreamingMarkdownSplitter(
  parse: StreamingMarkdownParser = parseBlocks,
): (text: string) => StreamingMarkdownSplit {
  let completeLines = "";
  let boundary = 0;
  let partStarts = [0];
  let hasDefinitions = false;
  // Where a list goes on in the next part.
  let listCuts = new Set<number>();

  function restart() {
    boundary = 0;
    partStarts = [0];
    listCuts = new Set();
  }

  function advance(lines: string) {
    if (lines === completeLines) return;
    if (!lines.startsWith(completeLines)) {
      // Not an append: nothing settled so far is known to hold.
      restart();
      hasDefinitions = false;
    }
    completeLines = lines;
    if (hasDefinitions) return;
    const open = lines.slice(boundary);
    const tree = parse(open);
    if (tree.children.some(hasDefinition)) {
      hasDefinitions = true;
      restart();
      return;
    }
    const mathSpans = findBlockMathSpans(open);
    let settled = 0;
    for (let index = 0; index < tree.children.length - 1; index++) {
      if (needsDocumentContext(tree.children[index])) break;
      // mdast starts some nodes after their indentation; the next parser needs it too.
      const nextStart = tree.children[index + 1].position!.start.offset!;
      const splitAt = open.lastIndexOf("\n", nextStart - 1) + 1;
      let crossesMath = false;
      let insideUnclosedMath = false;
      for (const span of mathSpans) {
        if (splitAt > span.start && splitAt < span.end) {
          crossesMath = true;
          if (span.end === Number.POSITIVE_INFINITY) insideUnclosedMath = true;
          break;
        }
      }
      if (insideUnclosedMath) break;
      if (!crossesMath) settled = splitAt;
    }
    const last = tree.children.at(-1);
    let isMidList = false;
    if (last?.type === "list") {
      const lineStart = open.lastIndexOf("\n", last.position!.start.offset! - 1) + 1;
      if (open.slice(settled, lineStart).trim() === "") {
        const mathStart = Math.min(...mathSpans.map((span) => span.start));
        const end = closedListItemsEnd(open, last, lineStart, mathStart);
        isMidList = end > lineStart;
        if (isMidList) settled = end;
      }
    }
    if (settled === 0) return;
    if (boundary - partStarts[partStarts.length - 1] >= HEAD_PART_LENGTH) partStarts.push(boundary);
    boundary += settled;
    if (isMidList) listCuts.add(boundary);
  }

  const part = (start: number, text: string): StreamingMarkdownPart => ({
    text,
    continuesList: listCuts.has(start),
  });

  return (text) => {
    advance(text.slice(0, text.lastIndexOf("\n") + 1));
    if (boundary === 0) return { head: [], tail: part(0, text) };
    const ends = [...partStarts.slice(1), boundary];
    return {
      head: partStarts.map((start, index) => part(start, text.slice(start, ends[index]))),
      tail: part(boundary, text.slice(boundary)),
    };
  };
}
