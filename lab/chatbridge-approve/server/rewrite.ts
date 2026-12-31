// The owner's notes to the agent inside a text, and the edit that comes back. The card waits for his tap before and after.
import type { DecideInput } from "../shared/approval";
import { subjectOf } from "../shared/mail";
import { notesIn, noteWords } from "../shared/notes";
import { asShown, checkShows } from "./ask";
import { isEmpty, isUnsentMessage, notesOf, partCount } from "./content";
import type { SendMessage, SendRecord } from "./store";

/** So long the agent has. After that the card is his again, with his words. */
export const REWRITE_MS = 15 * 60 * 1000;
const MAX_TEXT = 65_000;

/** What the agent hands in for one message. */
export interface EditRequest {
  id: string;
  profile: string;
  /** Its number on the card, from 1. Null where the card has only one. */
  message: number | null;
  /** Which notes it answers, as in the command the agent got. */
  round: number;
  text: string;
}

/** The unsent messages that hold a note, with their numbers. */
export const notedOf = (r: SendRecord): { message: SendMessage; number: number }[] =>
  r.messages.flatMap((message, at) => (isUnsentMessage(message) && notesOf(r, message).length > 0 ? [{ message, number: at + 1 }] : []));

/** The command that hands in the edit of one message. */
export function editCommand(r: SendRecord, number: number): string {
  const which = r.messages.length > 1 ? ` --message ${number}` : "";
  const round = r.rounds > 1 ? ` --round ${r.rounds}` : "";
  return `chat sends edit ${r.id}${which}${round} --text-file <file>`;
}

/** His notes go to the agent. An early yes was for other words, so it is over; the time he chose stays on the card. */
export function askForRewrite(r: SendRecord, now: number): void {
  r.rewrite = { since: now, from: r.state === "failed" ? "failed" : "waiting", error: r.state === "failed" ? r.error : null, ended: null };
  r.rounds += 1;
  for (const message of r.messages) message.beforeRewrite = null;
}

/** Finds the message an edit is for. Throws what the agent did wrong; nothing changed then. */
export function readEdit(r: SendRecord, req: EditRequest): { message: SendMessage; text: string } {
  if (r.state !== "rewriting") {
    throw new Error(
      r.rewrite?.ended === "no-answer"
        ? `too late: the owner has the card of send ${r.id} back, with his own words. Nothing changed. Do not ask for this send again`
        : `the owner does not wait for an edit of send ${r.id} (it is "${r.state}" now), so nothing changed. Only he can ask for one, with a note on the card`,
    );
  }
  const noted = notedOf(r);
  const commands = noted.map(({ number }) => editCommand(r, number)).join("\n");
  if (req.round !== r.rounds) throw new Error(`that edit is for older notes; he wrote new ones since. Look at \`chat sends ${r.id}\`, then run\n${commands}`);
  if (req.message === null && r.messages.length > 1) throw new Error(`this card has ${r.messages.length} messages, so say which one:\n${commands}`);
  const at = (req.message ?? 1) - 1;
  const message = noted.find(({ number }) => number === at + 1)?.message;
  if (!message) throw new Error(`message ${at + 1} has no open note of his. Still open:\n${commands}`);
  const text = asShown(req.text);
  if (text.length > MAX_TEXT) throw new Error(`the text is ${text.length} characters long, and ${MAX_TEXT} is the most`);
  if (message.mail && !subjectOf(text)) throw new Error("the first line has to be the subject, as `Subject: ...`, with an empty line after it");
  if (message.mail) checkShows(text);
  if (isEmpty({ ...message, text })) throw new Error("the text is empty");
  // After the job nobody fills a blank any more.
  const blanks = r.job && !r.job.done ? r.job.blanks : [];
  const [left] = notesIn({ text, agentText: message.originalText }, blanks);
  if (left) throw new Error(`the text still holds ${left.text.slice(0, 100)}. Do what the note asks and leave it out, braces too`);
  return { message, text };
}

/** Puts the edit in. True when no note is left, so the card can go back to him. */
export function takeEdit(r: SendRecord, message: SendMessage, text: string): boolean {
  message.beforeRewrite ??= message.text;
  message.text = text;
  // The card draws a filled text from its blanks, and these words are others.
  message.filled = null;
  message.parts = partCount(r.platform, message);
  if (notedOf(r).length > 0) return false;
  for (const m of r.messages) {
    if (m.beforeRewrite === null) continue;
    m.notes.push(...notesOf(r, { ...m, text: m.beforeRewrite }).map(noteWords));
    if (m.originalText === m.text) m.originalText = null;
  }
  return true;
}

/** Nobody hears of his notes any more once they are answered. The last notice is theirs: nothing else is told meanwhile. */
export function dropNotice(r: SendRecord): void {
  const asked = r.state === "rewriting" ? r.notices.at(-1) : undefined;
  if (asked) asked.done = true;
}

/** His own words again, with the notes, also where an edit came in already. */
export function putHisWordsBack(r: SendRecord): void {
  for (const message of r.messages) {
    if (message.beforeRewrite === null) continue;
    message.text = message.beforeRewrite;
    message.beforeRewrite = null;
    message.parts = partCount(r.platform, message);
  }
}

/** His next yes: the edit is what he wants, so there is nothing to undo or to mark any more. */
export function settleRewrite(r: SendRecord): void {
  r.rewrite = null;
  for (const message of r.messages) message.beforeRewrite = null;
}

/** He said that the braces are no note. That holds for these words, and only with that second yes. */
export function keepBraces(r: SendRecord, messages: readonly SendMessage[], confirm: DecideInput["confirm"]): boolean {
  const noted = messages.filter((message) => notesOf(r, message).length > 0);
  if (noted.length > 0 && confirm !== "braces") return false;
  for (const message of noted) message.asIs = true;
  return true;
}
