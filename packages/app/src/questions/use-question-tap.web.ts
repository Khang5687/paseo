import { useContext, useEffect, useRef } from "react";
import type { View } from "react-native";
import type { QuestionTap } from "./use-question-tap";
import { TapReplyTextContext, type TapReplyText } from "./question-tap";

/** A second click by then selects a word. */
const DOUBLE_CLICK_MS = 300;
const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6";
/** What does something else on a click, or is no part of a question's text. */
const NOT_TEXT =
  "a, button, input, textarea, summary, pre, table, blockquote, img, svg, [role=button], [role=link]";

const hasSelection = () => window.getSelection()?.isCollapsed === false;

/** The block's lines down to `clientY`. A line ends at a line break, not where it wraps. */
function linesThrough(block: Element, clientY: number): string {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLBRElement) {
      if (node.getBoundingClientRect().bottom > clientY) break;
      text += "\n";
    } else if (node.nodeType === Node.TEXT_NODE) {
      text += node.nodeValue ?? "";
    }
  }
  return text;
}

/** The reply's text as drawn, up to and with the clicked line, or null for a click beside it. */
function textThroughClick(reply: Element, event: MouseEvent): string | null {
  const target = event.target instanceof Element ? event.target : null;
  const block = target?.closest(BLOCKS);
  if (!block || !reply.contains(block)) return null;
  const before: string[] = [];
  for (const earlier of reply.querySelectorAll(BLOCKS)) {
    if (earlier === block) break;
    if (earlier.contains(block) || earlier.closest("blockquote")) continue;
    before.push(linesThrough(earlier, Infinity));
  }
  return [...before, linesThrough(block, event.clientY)].join("\n");
}

function listenForTaps(reply: HTMLElement, tap: TapReplyText): () => void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let hadSelection = false;
  const handleDown = () => {
    clearTimeout(waiting);
    hadSelection = hasSelection();
  };
  const handleClick = (event: MouseEvent) => {
    // A click that ends or clears a selection is about the text, not the question.
    if (event.defaultPrevented || event.detail > 1 || hadSelection || hasSelection()) return;
    if (event.target instanceof Element && event.target.closest(NOT_TEXT)) return;
    const text = textThroughClick(reply, event);
    if (text === null) return;
    if (event instanceof PointerEvent && event.pointerType === "touch") {
      tap(text);
      return;
    }
    waiting = setTimeout(() => {
      if (!hasSelection()) tap(text);
    }, DOUBLE_CLICK_MS);
  };
  // On the document: a second press anywhere takes the first one back.
  document.addEventListener("pointerdown", handleDown, true);
  reply.addEventListener("click", handleClick);
  return () => {
    clearTimeout(waiting);
    document.removeEventListener("pointerdown", handleDown, true);
    reply.removeEventListener("click", handleClick);
  };
}

/** Hears a tap on a question in a reply. */
export function useQuestionTap(reply: string): QuestionTap {
  const tap = useContext(TapReplyTextContext);
  const ref = useRef<View>(null);
  const mayAsk = reply.includes("❓");
  useEffect(() => {
    const view: unknown = ref.current;
    return mayAsk && tap && view instanceof HTMLElement ? listenForTaps(view, tap) : undefined;
  }, [mayAsk, tap]);
  return { ref, onTextPress: undefined };
}
