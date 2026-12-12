/**
 * The chat-retire skill's texts and verdicts (agent-home skills/chat-retire, owner Q307: retiring
 * never wakes a chat). `agent-home retire check` clears a chat with no model; the rest go to one
 * cheap reader that reads their digests. Keep the prompts below equal to the skill's "Reader
 * message" and "Fallback" texts, with their brackets filled.
 */

/** The reader, and the model a no-transcript chat is switched to for its fallback wake. */
export const READER_PROVIDER = "omp";
export const CHEAP_MODEL = "anthropic/claude-haiku-5-5";

/** Chats without a transcript woken per Save press (the skill's limit per run). */
export const MAX_FALLBACKS = 3;

/** Who the prompts name as the job's sender, where the skill writes `<your short id>`. */
const SENDER = "Paseo: the owner pressed Save, then archive";

export type RetireVerdict =
  | { kind: "sure" }
  | { kind: "reader"; why: string }
  | { kind: "no-transcript"; why: string };

export function shortId(agentId: string): string {
  return agentId.slice(0, 8);
}

/** Reads the one line `agent-home retire check` prints. */
export function parseRetireCheck(output: string): RetireVerdict {
  const line = output.trim();
  if (line === "sure") return { kind: "sure" };
  const needs = /^needs-reader:[ \t]*(.*)$/s.exec(line);
  if (!needs) throw new Error(`agent-home retire check printed "${line}"`);
  const noTranscript = /^no transcript:[ \t]*(.*)$/s.exec(needs[1]);
  return noTranscript
    ? { kind: "no-transcript", why: noTranscript[1] }
    : { kind: "reader", why: needs[1] };
}

const OPEN_SUBAGENTS = /(?:^|; )(\d+) open subagents? \(decide them first\): .*$/s;

/**
 * The check counts a chat's open subagents as a reason to read it. The ones in the same workspace
 * are archived with it, and each gets its own check, so that reason drops when it counts exactly
 * them. The check prints it last. Null: no reason is left.
 */
export function withoutWorkspaceSubagents(
  why: string,
  subagentsInWorkspace: number,
): string | null {
  const match = OPEN_SUBAGENTS.exec(why);
  if (!match || Number(match[1]) !== subagentsInWorkspace) return why;
  return why.slice(0, match.index) || null;
}

export interface ReaderChat {
  agentId: string;
  name: string;
  why: string;
  subagentsInWorkspace: number;
}

/** The skill's "Reader message", with the chat list filled in. */
export function buildReaderPrompt(chats: readonly ReaderChat[]): string {
  const list = chats.map((chat) => {
    const archivedWith =
      chat.subagentsInWorkspace > 0
        ? ` (its ${chat.subagentsInWorkspace} subagent${chat.subagentsInWorkspace === 1 ? "" : "s"} in this workspace are archived with it: done)`
        : "";
    return `${shortId(chat.agentId)} ${chat.name} (full id ${chat.agentId}): ${chat.why}${archivedWith}`;
  });
  return [
    `Chat retire reader (a job from ${SENDER}). You save what only these chats know, from their short transcripts; you never wake a chat. Chats, one per line (short id, title, why a script could not clear it):`,
    ...list,
    "For each chat, one at a time, in this order:",
    "A. Run `agent-home chat digest <full chat id>`. It prints the owner's messages and the agent's final reply to each (long replies are cut in the middle). Read only that. Nothing else is in your context about the chat.",
    'B. Every answer the owner gave there that is not in a decisions file yet: `agent-home decisions set <file> <slug> "<text>" --source owner --said "<his exact words, copied from the digest>" --from-chat <full chat id>`. File: the folder the repo\'s AGENTS.md names, else `<repo>/.agents/decisions/<topic>.md` (the chat\'s cwd is in the digest); system topics `~/git/agent-home/decisions/`. Read that topic file first and skip what is settled. Only what he said; your own conclusions are not decisions. If the quote check blocks you, the words are not his exactly: drop it and list it under Open.',
    "C. Lessons and facts worth keeping: `agent-home memory add` (or the project's docs).",
    "D. Open work in the last reply (its `Left to do`): write each item where its owner will see it (a Home card per the home-tasks skill, the brief, or a decisions line); name where. Work that already sits in a file or card: name that.",
    'E. Open questions: for each `Qn` of this chat in `agent-home q open --all` (the chat id is in the line): when the digest shows he answered it, `agent-home q close Qn --chat <chat id> --said "<his exact words>"`; one he still must answer stays open and goes under Questions as `Qn still open`.',
    "F. Files and subagents: you cannot commit for the chat. Name each uncommitted or unpushed path or branch the script reasons list, and who finishes it. Subagents: say `keep (why)` or `done` only if the digest says; else `keep (parent decides)`.",
    "Then print, for that chat:",
    "RETIRE <short id>",
    "Saved: <where, or none>",
    "Open: none | <what, who, written in which file or card>",
    "Files: clean | <path: state, who finishes it>",
    "Questions: none | <Qn ✅ | Qn still open>",
    "Subagents: none | <short id: keep why | done>",
    "Sure: yes | no, <why>",
    "After the last chat, stop. Do not message the chats or anyone else. Never run archive_agent.",
  ].join("\n");
}

/** The skill's "Fallback" wake, for a chat whose check found no transcript. */
export function buildFallbackPrompt(
  subagents: readonly { agentId: string; name: string }[],
): string {
  const list =
    subagents.length > 0
      ? subagents.map((subagent) => `${shortId(subagent.agentId)} ${subagent.name}`).join(", ")
      : "none";
  return [
    `Chat retire fallback (a job from ${SENDER}; do it now, then reply with only your ✅/✖️ question lines, if any, and the block below).`,
    "This chat is about to be archived and has no transcript another agent can read, so only you can save what you know:",
    '1. Every answer the owner gave here that is not in a decisions file yet: `agent-home decisions set <file> <slug> "<text>" --source owner --said "<his exact words>"`.',
    "2. Lessons and facts worth keeping: `agent-home memory add` (or the project's docs).",
    "3. Open work: write each item where its owner will see it (a Home card, the brief, or a decisions line) and name where.",
    "4. Uncommitted files and worktrees: commit your finished work per the repo's rules; name the rest.",
    "5. Your open questions to the owner (`agent-home q open --all`): `✅ Qn: answered, <his exact words>`, `✖️ Qn: dropped, <why>`, or leave open and name it under Questions.",
    `6. Your open subagents: ${list}. For each say keep (why) or done.`,
    "Reply exactly:",
    "RETIRE <your short id>",
    "Saved: <where, or none>",
    "Open: none | <what, who, written in which file or card>",
    "Files: clean | <path: state, who finishes it>",
    "Questions: none | <Qn ✅ | Qn ✖️ | Qn still open>",
    "Subagents: none | <short id: keep why | done>",
    "Sure: yes | no, <why>",
  ].join("\n");
}

const HEADER = /^[ \t>*_-]*RETIRE[ \t]+([0-9a-f-]{4,36})\b.*$/gim;

/** The RETIRE blocks of a text, by the id each names. A later block for the same id wins. */
export function retireBlocks(text: string): Map<string, string> {
  const headers = [...text.matchAll(HEADER)];
  const blocks = new Map<string, string>();
  headers.forEach((header, index) => {
    const end = headers[index + 1]?.index ?? text.length;
    blocks.set(header[1].toLowerCase(), text.slice(header.index, end));
  });
  return blocks;
}

/** The block of a chat: one whose id is a prefix of the chat's. */
export function blockFor(blocks: Map<string, string>, agentId: string): string | null {
  const id = agentId.toLowerCase();
  let found: string | null = null;
  for (const [blockId, block] of blocks) {
    if (id.startsWith(blockId)) found = block;
  }
  return found;
}

function field(block: string, name: string): string | null {
  const match = new RegExp(`^[ \\t>*_-]*${name}:[ \\t*_]*(.*)$`, "im").exec(block);
  return match ? match[1].replace(/[*_]+/g, "").trim() : null;
}

/**
 * The skill's sort of one RETIRE block: sure only when it says `Sure: yes`, no question of it is
 * still open, and it keeps no subagent. Null when sure, else why not.
 */
export function blockProblem(block: string): string | null {
  const sure = field(block, "Sure");
  if (sure === null) return "its RETIRE block has no Sure line";
  if (!/^yes\b/i.test(sure)) return `says Sure: ${sure}`;
  const questions = field(block, "Questions");
  if (questions && /still open/i.test(questions)) return `has a question still open: ${questions}`;
  const subagents = field(block, "Subagents");
  if (subagents && /\bkeep\b/i.test(subagents)) return `keeps a subagent: ${subagents}`;
  return null;
}
