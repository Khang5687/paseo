/**
 * Sections of an agent's reply, read with plain expressions (no model). The host's save before
 * archive check and the app's project page share them, so both read a reply the same way.
 *
 * Does a chat's reply still list open work? The same test agent-home's archive guard runs before an
 * agent archives a chat (hooks/_adapters/open-work.json), so the app's "save it first?" and the
 * agent-side guard agree. Keep the expressions below equal to that file.
 *
 * Rule: take the last `Left to do` line of the reply. The section runs to the first later
 * `Parked:` or `Board:` line, heading, or `---` rule, or the end of the reply; blank lines inside it
 * do not end it. Each non-blank line (and the text after `Left to do:`) is one item, with list
 * marks, numbers and bold marks stripped and an inline `Parked:` tail cut. An item that only says
 * "nothing" (Nothing left, none, n/a, a dash) is not work.
 */

const FLAGS = "i";
const START = /^[ \t>#*_-]*left to do(?:[*_]*[ \t]*:[*_]*[ \t]*(.*)|[*_]*[ \t]*)$/gim;
const ENDS = [
  /^[ \t>*_]*(?:parked|board)[*_]*[ \t]*:/,
  /^#{1,6}[ \t]/,
  /^[ \t]*(?:---+|\*\*\*+)[ \t]*$/,
].map((rx) => new RegExp(rx.source, FLAGS));
const BULLET = new RegExp(/^[ \t>*_-]*(?:\d+[.)][ \t]*)?/.source, FLAGS);
const CUT = new RegExp(/[ \t]+[*_]*parked[*_]*[ \t]*:.*$/.source, FLAGS);
const NOTHING = [
  /^(?:nothing(?: left| open| to do| more)?|none|no open work|n\/a|nil)$/,
  /^[-\u2013\u2014]+$/,
].map((rx) => new RegExp(rx.source, FLAGS));

/** The items of the reply's last `Left to do` section that are real work; empty when none. */
export function openWork(text: string): string[] {
  let last: RegExpExecArray | undefined;
  for (const match of text.matchAll(START)) last = match;
  if (!last) return [];
  const lines = [last[1] ?? ""];
  for (const line of text
    .slice(last.index + last[0].length)
    .split("\n")
    .slice(1)) {
    if (ENDS.some((end) => end.test(line))) break;
    lines.push(line);
  }
  const items: string[] = [];
  for (const raw of lines) {
    const item = raw
      .replace(BULLET, "")
      .replace(CUT, "")
      .replace(/[*_\s]+$/, "")
      .trim();
    if (!item) continue;
    const plain = item.toLowerCase().replace(/[.!\s]+$/, "");
    if (!NOTHING.some((nothing) => nothing.test(plain))) items.push(item);
  }
  return items;
}

/** The reply's chat-retire `RETIRE` block: whether it has one and whether it says `Sure: yes`. */
export function retireBlock(text: string): { sure: boolean; sureLine: string | null } | null {
  if (!/^[ \t>*_-]*RETIRE[ \t]+[0-9a-f-]{4,36}\b/im.test(text)) return null;
  const sure = /^[ \t>*_-]*Sure:[ \t*_]*(.*)$/im.exec(text);
  const sureLine = sure ? sure[1].replace(/[*_]+/g, "").trim() : null;
  return { sure: sureLine !== null && /^yes\b/i.test(sureLine), sureLine };
}

const GOAL = /^[ \t>*_-]*goal[*_]*[ \t]*:[*_]*[ \t]*(.*)$/gim;

function stripBold(text: string): string {
  return text
    .replace(/\*\*|__/g, "")
    .replace(/[*_\s]+$/, "")
    .trim();
}

const FENCE = /^[ \t>]*(?:[-*][ \t]+)?(`{3,}|~{3,})/;
/** `C91: <what it does>`, the line above a command to run. */
const COMMAND_TITLE = /^[ \t>*_-]*C\d+[*_]*[ \t]*:/;

/** The reply without its code blocks and the `C91:` lines that name them: they are not status. */
function withoutCommands(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const mark = FENCE.exec(line)?.[1] ?? null;
    if (fence !== null) {
      const closes = mark !== null && mark.startsWith(fence) && line.trim().endsWith(mark);
      if (closes) fence = null;
      continue;
    }
    if (mark !== null) {
      fence = mark;
      continue;
    }
    if (!COMMAND_TITLE.test(line)) kept.push(line);
  }
  return kept.join("\n");
}

/**
 * What a reply says about where its chat stands: its last `Goal:` line and the items of its last
 * `Left to do` section (the `openWork` rule), bold marks removed. A command to run is not an item:
 * it has its own row under Your to-dos. Null when the reply has neither, so a caller can look
 * further back for the reply that does.
 */
export function replyNow(reply: string): { goal: string | null; left: string[] } | null {
  const text = withoutCommands(reply);
  let goal: string | null = null;
  for (const match of text.matchAll(GOAL)) {
    const cleaned = stripBold(match[1] ?? "");
    if (cleaned) goal = cleaned;
  }
  const hasLeft = text.match(START) !== null;
  if (goal === null && !hasLeft) return null;
  return { goal, left: openWork(text).map(stripBold).filter(Boolean) };
}
