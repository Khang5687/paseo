import type { ComposerInputSnapshot } from "@/composer/input/input";

/** Answers as Copy answers writes them: "Q5 (Theme) dark". */
const COPIED_ANSWERS = /^Q\d+ \([^\n]+\) \S/;

/** Copied answers on lines of their own, wherever the caret stands: the host reads them by line. */
export function onOwnLines({ text, selection }: ComposerInputSnapshot, pasted: string): string {
  if (!COPIED_ANSWERS.test(pasted)) return pasted;
  const before = text.slice(0, Math.min(selection.start, selection.end));
  const after = text.slice(Math.max(selection.start, selection.end));
  const opening = before === "" || before.endsWith("\n") ? "" : "\n";
  const closing = after === "" || after.startsWith("\n") || pasted.endsWith("\n") ? "" : "\n";
  return opening + pasted + closing;
}

/** The text with `inserted` in place of the selection, and the caret after it. */
export function insertAtSelection(
  { text, selection }: ComposerInputSnapshot,
  inserted: string,
): ComposerInputSnapshot {
  const start = Math.min(selection.start, selection.end);
  const end = Math.max(selection.start, selection.end);
  const caret = start + inserted.length;
  return {
    text: text.slice(0, start) + inserted + text.slice(end),
    selection: { start: caret, end: caret },
  };
}
