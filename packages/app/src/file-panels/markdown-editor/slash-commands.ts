import type { EditorState, TransactionSpec } from "@codemirror/state";

export type SlashCommandId = "heading" | "list" | "checkbox" | "table" | "code" | "link" | "quote";

export interface SlashCommand {
  id: SlashCommandId;
  /** A glyph drawn before the label. */
  icon: string;
  /** The Markdown the command writes, shown after the label. */
  hint: string;
  text: string;
  /** Where the cursor lands, or what gets selected, as offsets into `text`. */
  cursor: number | [number, number];
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: "heading", icon: "H", hint: "##", text: "## ", cursor: 3 },
  { id: "list", icon: "•", hint: "-", text: "- ", cursor: 2 },
  { id: "checkbox", icon: "☐", hint: "- [ ]", text: "- [ ] ", cursor: 6 },
  {
    id: "table",
    icon: "⊞",
    hint: "| |",
    text: "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |",
    cursor: [2, 10],
  },
  { id: "code", icon: "{}", hint: "```", text: "```\n\n```", cursor: 4 },
  { id: "link", icon: "↗", hint: "[ ]( )", text: "[text](https://)", cursor: [1, 5] },
  { id: "quote", icon: "❝", hint: ">", text: "> ", cursor: 2 },
];

/** A "/" typed alone at the start of a line, and what follows it up to the cursor. */
export interface SlashQuery {
  /** Where the "/" is. */
  from: number;
  /** The cursor. */
  to: number;
  query: string;
}

const SLASH_AT_LINE_START = /^\s*\/([A-Za-z]*)$/;

export function slashQueryAt(state: EditorState): SlashQuery | null {
  const selection = state.selection.main;
  if (!selection.empty) return null;
  const line = state.doc.lineAt(selection.head);
  const match = SLASH_AT_LINE_START.exec(state.doc.sliceString(line.from, selection.head));
  if (!match) return null;
  return {
    from: selection.head - match[1].length - 1,
    to: selection.head,
    query: match[1].toLowerCase(),
  };
}

/** The commands whose label contains the query; the label is what the reader sees. */
export function matchingSlashCommands(
  query: string,
  labels: Record<SlashCommandId, string>,
): SlashCommand[] {
  return SLASH_COMMANDS.filter((command) => labels[command.id].toLowerCase().includes(query));
}

/** Replaces the "/" and the query with the command's Markdown. */
export function applySlashCommand(query: SlashQuery, command: SlashCommand): TransactionSpec {
  const [anchor, head] =
    typeof command.cursor === "number" ? [command.cursor, command.cursor] : command.cursor;
  return {
    changes: { from: query.from, to: query.to, insert: command.text },
    selection: { anchor: query.from + anchor, head: query.from + head },
    userEvent: "input",
    scrollIntoView: true,
  };
}
