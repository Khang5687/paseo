import { DONE_LINE_MS, OLD_AFTER_MS, OWN_CHAT, isUnclear, openNotes, type CardMessage, type SendCard } from "../shared/approval";
import { blanksOf, splitBlanks } from "../shared/blanks";
import { changedWords } from "../shared/changed-words";
import type { Note } from "../shared/notes";
import type { Mark } from "./review-parts";
import { whenText } from "./times";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const APP_NAMES: Record<string, string> = { wa: "WhatsApp", zalo: "Zalo" };

export function appName(card: SendCard): string {
  return APP_NAMES[card.platform] ?? card.platform;
}

/** Inside a sentence: "to Jordan", "to you". */
export function chatName(card: SendCard): string {
  return card.chatName === OWN_CHAT ? "you" : (card.chatName ?? card.chatId);
}

export function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** "just now", "5 minutes ago", "2 days ago". */
export function ageText(then: number, now: number): string {
  const age = Math.max(0, now - then);
  if (age < MINUTE) return "just now";
  if (age < HOUR) return `${plural(Math.floor(age / MINUTE), "minute")} ago`;
  if (age < DAY) return `${plural(Math.floor(age / HOUR), "hour")} ago`;
  return `${plural(Math.floor(age / DAY), "day")} ago`;
}

/** "now", "5 min", "4 h", "2 d": beside other words on a phone. */
export function shortAge(then: number, now: number): string {
  const age = Math.max(0, now - then);
  if (age < MINUTE) return "now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min`;
  if (age < DAY) return `${Math.floor(age / HOUR)} h`;
  return `${Math.floor(age / DAY)} d`;
}

/** "12:28" today, "25 Dec 12:28" any other day. */
export function clockText(at: number, now: number): string {
  const date = new Date(at);
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()];
  return `${date.getDate()} ${month} ${time}`;
}

export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Waits for a tap, or goes out soon unless he stops it. The others that go out by themselves are on the Sends page. */
export function needsHim({ state }: SendCard): boolean {
  return state === "waiting" || state === "holding" || state === "sending" || state === "failed" || state === "unknown";
}

/** The host drops these on its next change; the card's own clock takes the line away on time. */
export function isGone(card: SendCard, now: number): boolean {
  return card.state === "sent" && now - card.stateAt > DONE_LINE_MS;
}

/** The whole card in one line: what a folded or finished one says. */
export function lineText(card: SendCard, now: number): string {
  const to = chatName(card);
  const count = card.messages.length;
  const out = sentCount(card);
  switch (card.state) {
    case "waiting":
      return count > 1 ? `${count} messages to ${to} wait` : `Message to ${to} waits`;
    case "rewriting":
      return `The agent edits the ${count > 1 ? "messages" : "message"} to ${to}`;
    case "armed":
      return `Goes out when done, to ${to}`;
    case "holding":
      return card.due === null ? `Goes out soon to ${to}` : `Goes out ${whenText(card.due, now)} to ${to}`;
    case "scheduled":
      return `Goes out ${whenText(card.due ?? now, now)} to ${to}`;
    case "sending":
      return `Sending ${count > 1 ? `${Math.min(out + 1, count)} of ${count} ` : ""}to ${to}…`;
    case "failed":
      if (card.messages.some(isPartly)) return `Only part went out to ${to}`;
      if (out > 0) return `${out} of ${count} messages went out to ${to}`;
      return count > 1 ? `${count} messages to ${to} did not go out` : `Message to ${to} did not go out`;
    case "unknown":
      return count > 1 ? `Did ${unclearName(card)} to ${to} go out?` : `Did the message to ${to} go out?`;
    case "declined":
    case "withdrawn":
      return `Not sent to ${to}`;
    case "sent":
      return `Sent ${clockText(card.stateAt, now)} to ${to}${count > 1 ? `: ${count} messages` : ""}`;
  }
}

/** What went wrong, in full. Null while nothing did. */
export function problemText(card: SendCard): string | null {
  const reason = card.error ? ` ${sentence(card.error)}` : "";
  const count = card.messages.length;
  if (card.state === "unknown" && (count === 1 || card.messages.some(isUnclear))) {
    const it = count > 1 ? `${capital(unclearName(card))} of ${count}` : "It";
    return `${it} may have gone out. Look in ${appName(card)} before you send it again.${reason}`;
  }
  if (card.state === "waiting") return card.error && sentence(card.error);
  if (card.state !== "failed" && card.state !== "unknown") return null;
  const [only] = card.messages;
  if (only && count === 1 && only.partsSent > 0) {
    return `${only.partsSent} of ${plural(only.parts, "message")} went out, then it stopped.${reason}`;
  }
  const partly = card.messages.findIndex(isPartly);
  if (partly >= 0) return `Message ${partly + 1} of ${count} went out only in part.${reason}`;
  if (sentCount(card) > 0) {
    return `${sentCount(card)} of ${count} messages went out, then it stopped.${reason}`;
  }
  return `Not sent.${reason}`;
}

const isPartly = (m: CardMessage): boolean => m.state !== "sent" && m.partsSent > 0;
export const sentCount = (card: SendCard): number => card.messages.filter((m) => m.state === "sent").length;

/** "message 2": the bubble nobody can be sure of. */
export function unclearName(card: SendCard): string {
  const open = card.messages.findIndex(isUnclear);
  return `message ${(open >= 0 ? open : card.messages.findIndex((m) => m.state === "unknown")) + 1}`;
}

/** What stands under one bubble of several once he tapped Send. */
export function markOf(card: SendCard, message: CardMessage): Mark | null {
  const isShared = ["sending", "failed", "unknown"].includes(card.state) || (card.state === "rewriting" && sentCount(card) > 0);
  if (card.messages.length === 1 || !isShared) return null;
  if (message.state === "sent") return { label: "Sent", tone: "good" };
  if (message.state === "sending") return { label: "Sending", tone: "busy" };
  if (message.partsSent > 0 && message.state === "unknown") {
    return { label: `At least ${message.partsSent} of ${message.parts} parts went out`, tone: "bad" };
  }
  if (message.partsSent > 0) return { label: `${message.partsSent} of ${message.parts} parts went out`, tone: "bad" };
  if (message.state === "unknown") return { label: "May have gone out", tone: "bad" };
  if (card.state === "sending") return { label: "Waits its turn", tone: "quiet" };
  return { label: "Not sent", tone: message.state === "failed" ? "bad" : "quiet" };
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function sentence(text: string): string {
  const trimmed = text.trim();
  return capital(trimmed) + (/[.!?)]$/.test(trimmed) ? "" : ".");
}

/** A stretch of a message: plain words, a part the agent filled in, a blank it still has to, or a note to it. */
export interface Stretch {
  text: string;
  as: "plain" | "filled" | "blank" | "note";
}

/** His notes to the agent, by the host's rule: with one of these it cannot go out. `edited`: his own words in their place. */
export const notesOf = (card: SendCard, message: CardMessage, edited: string = message.text): Note[] =>
  openNotes(card.job, edited === message.text ? message : { text: edited, agentText: message.agentText ?? message.text, filled: null, asIs: false });

/** The words of a message with its blanks. `edited`: his own words in their place. */
export function stretchesOf(card: SendCard, message: CardMessage, edited?: string): Stretch[] {
  const known = card.job?.blanks ?? [];
  const filled = edited === undefined ? message.filled : null;
  const whole = filled?.template ?? edited ?? message.text;
  const between = (start: number, end?: number): Stretch[] =>
    splitBlanks(whole.slice(start, end)).map(({ text, blank }) => {
      if (blank === null || !known.includes(blank)) return { text, as: "plain" };
      const value = filled && Object.hasOwn(filled.values, blank) ? filled.values[blank] : undefined;
      return value === undefined ? { text: blank, as: "blank" } : { text: value, as: "filled" };
    });
  const notes = notesOf(card, message, edited);
  return [...notes.flatMap(({ start, text }, at): Stretch[] => [...between(notes[at - 1]?.end ?? 0, start), { text, as: "note" }]), ...between(notes.at(-1)?.end ?? 0)];
}

/** Those stretches, and in the agent's edit after his notes the words that are new in it. */
export function shownWords(card: SendCard, message: CardMessage, edited?: string): (Stretch | { text: string; as: "new" })[] {
  const stretches = stretchesOf(card, message, edited);
  if (edited !== undefined || message.beforeRewrite === null) return stretches;
  const pieces = changedWords(message.beforeRewrite, message.text).filter(({ kind }) => kind !== "old");
  const added: { start: number; end: number }[] = [];
  let at = 0;
  for (const { kind, text } of pieces) {
    const start = at;
    at += text.length;
    if (kind !== "new" || !text.trim()) continue;
    const last = added.at(-1);
    // One mark for new words in a row: the spaces between them are in the old text somewhere too.
    if (last && message.text.slice(last.end, start).trim() === "") last.end = at;
    else added.push({ start, end: at });
  }
  at = 0;
  return stretches.flatMap((stretch) => {
    const from = at;
    at += stretch.text.length + (stretch.as === "blank" ? 2 : 0);
    if (stretch.as !== "plain") return [stretch];
    const cut: (Stretch | { text: string; as: "new" })[] = [];
    let done = from;
    for (const part of added) {
      const [start, stop] = [Math.max(part.start, from), Math.min(part.end, at)];
      if (start >= stop) continue;
      cut.push({ text: message.text.slice(done, start), as: "plain" }, { text: message.text.slice(start, stop), as: "new" });
      done = stop;
    }
    cut.push({ text: message.text.slice(done, at), as: "plain" });
    return cut.filter(({ text }) => text !== "");
  });
}

/** The same rule as on the host: with one of these open it cannot go out. */
export const openBlanks = (card: SendCard, message: CardMessage, edited?: string): string[] =>
  stretchesOf(card, message, edited).flatMap(({ text, as }) => (as === "blank" ? [text] : []));

/** The open blank that takes more than a few words. */
export const sentenceIn = (card: SendCard): string | null => {
  const name = card.job?.done ? null : (card.job?.sentence ?? null);
  return name !== null && card.messages.some((m) => blanksOf([m.text]).includes(name)) ? name : null;
};

/** It did not go out, or nobody knows, or it came back to him with a reason. */
export const isTrouble = ({ state, error }: SendCard): boolean =>
  state === "failed" || state === "unknown" || (state === "waiting" && error !== null);

/** Asks whether it may go out with his notes in it. One yes for all of it, so it says how old the ask is and when it goes. */
export function asItIsText(card: SendCard, notes: readonly Note[], when: string, now: number): string {
  const words = notes[0]?.text.replace(/\s+/g, " ") ?? "";
  const shown = words.length > 60 ? `${words.slice(0, 40)}…${words.slice(-15)}` : words;
  const [more, them] = notes.length > 1 ? [` and ${notes.length - 1} more`, "them"] : ["", "it"];
  const age = now - card.askedAt > OLD_AFTER_MS ? `Asked ${ageText(card.askedAt, now)}. ` : "";
  return `${age}Send ${card.messages.length === 1 ? "it" : "them"} ${when}, with ${shown}${more}, as it stands? The agent will not see ${them}.`;
}
