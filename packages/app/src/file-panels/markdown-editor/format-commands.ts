import type { EditorState, TransactionSpec } from "@codemirror/state";

/** The buttons of the bar above the phone keyboard, left to right. */
export const KEYBOARD_BAR_COMMANDS = [
  "bold",
  "italic",
  "list",
  "checkbox",
  "slash",
  "undo",
  "hide",
] as const;
export type KeyboardBarCommand = (typeof KEYBOARD_BAR_COMMANDS)[number];

const LIST_MARK = /^(\s*)([-*+] (\[[ xX]\] )?)?/;

function cursorLine(state: EditorState) {
  const line = state.doc.lineAt(state.selection.main.head);
  const match = LIST_MARK.exec(line.text)!;
  return {
    line,
    markFrom: line.from + match[1].length,
    mark: match[2] ?? "",
    hasBox: match[3] !== undefined,
  };
}

/** Wraps the selection in `mark` (`**` bold, `*` italic); an empty selection gets an empty pair. */
export function wrapSelection(state: EditorState, mark: string): TransactionSpec {
  const { from, to } = state.selection.main;
  return {
    changes: [
      { from, insert: mark },
      { from: to, insert: mark },
    ],
    selection: { anchor: from + mark.length, head: to + mark.length },
    userEvent: "input",
  };
}

/** Makes the cursor's line a list item, or a list item (box or not) a plain line. */
export function toggleListItem(state: EditorState): TransactionSpec {
  const { markFrom, mark } = cursorLine(state);
  return {
    changes: mark
      ? { from: markFrom, to: markFrom + mark.length }
      : { from: markFrom, insert: "- " },
    userEvent: "input",
  };
}

/** Makes the cursor's line a box item: a list item gains a box, a box item turns plain. */
export function toggleCheckboxItem(state: EditorState): TransactionSpec {
  const { markFrom, mark, hasBox } = cursorLine(state);
  let changes;
  if (hasBox) changes = { from: markFrom, to: markFrom + mark.length };
  else if (mark) changes = { from: markFrom + mark.length, insert: "[ ] " };
  else changes = { from: markFrom, insert: "- [ ] " };
  return { changes, userEvent: "input" };
}

/** A "/" where the insert menu opens: at the cursor on a blank line, else on a new line below. */
export function insertSlash(state: EditorState): TransactionSpec {
  const { line } = cursorLine(state);
  const blank = line.text.trim() === "";
  const at = blank ? state.selection.main.head : line.to;
  const insert = blank ? "/" : "\n/";
  return {
    changes: { from: at, insert },
    selection: { anchor: at + insert.length },
    userEvent: "input.type",
    scrollIntoView: true,
  };
}
