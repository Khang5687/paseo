// A note to the agent: {make this shorter}, written by the owner inside a text that an agent wrote for him. It must
// never go out. Nothing here knows about chats or posts.

export interface Note {
  start: number;
  end: number;
  /** As it stands, with its braces. */
  text: string;
}

/** What decides whether a brace is a note of his. */
export interface NotedText {
  text: string;
  /** What the agent wrote, when these are other words. Null: every brace is the agent's own. */
  agentText: string | null;
}

/**
 * His notes in a text, in order. A brace that the agent wrote and he left as it is counts as no note, nor does one of
 * the `blanks` that the agent still fills in.
 */
export function notesIn({ text, agentText }: NotedText, blanks: readonly string[] = []): Note[] {
  if (agentText === null) return [];
  const known = new Set(braces(agentText, blanks).map((brace) => brace.text));
  return braces(text, blanks).filter((brace) => !known.has(brace.text));
}

/** The words of a note alone. */
export const noteWords = ({ text }: Note): string => text.slice(1, text.endsWith("}") ? -1 : undefined).trim();

/** Every "{", to its "}". Without one it ends with its line. */
function braces(text: string, blanks: readonly string[]): Note[] {
  const closed = closings(text);
  const found: Note[] = [];
  let start = text.indexOf("{");
  while (start >= 0) {
    const from = start;
    const blank = blanks.find((name) => text.startsWith(`{${name}}`, from));
    const line = text.indexOf("\n", from);
    const end = blank === undefined ? (closed.get(from) ?? (line < 0 ? text.length : line)) : from + blank.length + 2;
    if (blank === undefined) found.push({ start: from, end, text: text.slice(from, end) });
    start = text.indexOf("{", end);
  }
  return found;
}

/** Where each "{" that has its own "}" ends. A blank inside a note keeps its own. */
function closings(text: string): Map<number, number> {
  const open: number[] = [];
  const ends = new Map<number, number>();
  for (let at = text.search(/[{}]/); at >= 0 && at < text.length; at += 1) {
    if (text[at] === "{") open.push(at);
    else if (text[at] === "}") {
      const start = open.pop();
      if (start !== undefined) ends.set(start, at + 1);
    }
  }
  return ends;
}
