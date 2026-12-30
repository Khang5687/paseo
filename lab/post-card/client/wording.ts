import type { Note } from "../shared/copied/notes";
import { DONE_LINE_MS, OLD_AFTER_MS, agentPosts, siteName, type PostCard } from "../shared/post";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const plural = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? "" : "s"}`;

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

/** "14:30" today, "28 Dec 14:30" any other day. */
export function clockText(at: number, now: number): string {
  const date = new Date(at);
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()];
  return `${date.getDate()} ${month} ${time}`;
}

function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** "0:14 · 7.5 MB" */
export function fileFacts({ seconds, size }: { seconds: number | null; size: number }): string {
  if (seconds === null) return sizeText(size);
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")} · ${sizeText(size)}`;
}

/** The end of a host name says whose page it is, so a long one loses its start. */
export const shortHost = (host: string): string => (host.length > 24 ? `…${host.slice(-23)}` : host);

/** Heads the card. The site stands in the line under it. */
export function cardTitle(card: PostCard): string {
  if (card.liveText !== null) return card.to ? `Change your reply to ${card.to}` : "Change your post";
  return card.to ? `Reply to ${card.to}` : "New post";
}

/** Inside a sentence: "reply to yaros1av". */
function shortName(card: PostCard): string {
  if (card.liveText !== null) return `change on ${siteName(card.site)}`;
  return card.to ? `reply to ${card.to}` : `post on ${siteName(card.site)}`;
}

/** Tells two posts on one site apart: the first words, or of a change the first line that is new. */
export function aboutText(card: PostCard): string {
  const old = new Set(card.liveText?.split("\n").map((line) => line.trim()));
  const lines = card.text.split("\n").map((line) => line.trim()).filter(Boolean);
  const words = card.liveText === null && card.title ? card.title : (lines.find((line) => !old.has(line)) ?? lines[0] ?? card.files[0]?.name ?? "");
  return [words, card.where].filter(Boolean).join(" · ");
}

/** He has to do something. The others go on by themselves. */
export function needsHim(card: PostCard): boolean {
  if (card.state === "posted") return card.onPage !== null;
  return card.state === "waiting" || card.state === "copied" || card.state === "failed" || card.state === "unclear";
}

/** One line that says how it ended. */
export const isDone = (card: PostCard): boolean => card.state === "posted" && card.onPage === null;

/** The host drops these on its next change; the card's own clock takes the line away on time. */
export const isGone = (card: PostCard, now: number): boolean => isDone(card) && now - card.stateAt > DONE_LINE_MS;

/** The whole card in one line. */
export function lineText(card: PostCard, now: number): string {
  const name = shortName(card);
  switch (card.state) {
    case "waiting":
      return card.error && card.rewritten === null ? `Tap Post again: ${name}` : `Waits for you: ${name}`;
    case "changing":
      return card.wish === null ? `The agent edits it: ${name}` : `New version comes: ${name}`;
    case "planned":
      return `Goes out at ${clockText(card.notBefore ?? now, now)}: ${name}`;
    case "ready":
      return `Waits for the agent: ${name}`;
    case "posting":
      return `Posting now: ${name}`;
    case "copied":
      return `Did you post it? ${name}`;
    case "failed":
      return `Not posted: ${name}`;
    case "unclear":
      return `Is it out? ${name}`;
    default:
      return card.onPage === null
        ? `Posted ${clockText(card.stateAt, now)}: ${name}`
        : `Other words on the page: ${name}`;
  }
}

const laterText = (card: PostCard, now: number): string | null =>
  card.notBefore !== null && card.notBefore > now ? `Goes out at ${clockText(card.notBefore, now)}, not before.` : null;

/** What went wrong, in full. Null while nothing did. */
export function problemText(card: PostCard, copyFailed: boolean, now: number): string | null {
  const later = laterText(card, now);
  const time = later ? ` ${later}` : "";
  const reason = card.error ? sentence(card.error) : "";
  switch (card.state) {
    case "waiting":
      if (card.rewritten === "no-answer") return reason;
      return card.error ? `${reason} Tap Post once more.${time}` : null;
    case "copied":
      return copyFailed ? "Could not copy the text. Hold it here to copy it by hand." : null;
    case "failed":
      return `Not posted. ${reason}${time}`;
    case "unclear":
      return `It may be out. Look at the page before you post it again. ${reason}`;
    case "posted":
      return card.onPage === null ? null : "It is out, but the page does not show the words you approved.";
    default:
      return null;
  }
}

/** Above the buttons: what the tap will do that he can't see on the button. */
export function noteText(card: PostCard, now: number): string | null {
  switch (card.state) {
    case "waiting":
      if (card.error) return null; // the problem says it, and with the keyboard open there is no room for both
      if (!agentPosts(card.site) && card.files.length > 0) return "Open each file to save it first.";
      return laterText(card, now);
    case "changing":
      return card.wish === null ? "The agent is editing it. It comes back here for your yes." : `You asked: ${card.wish}`;
    case "planned":
      return `Goes out at ${clockText(card.notBefore ?? now, now)}.`;
    case "ready":
      return "Approved. The agent posts it next.";
    case "posting":
      return "The agent posts it now.";
    case "copied":
      return "Did you post it?";
    default:
      return null;
  }
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1) + (/[.!?)]$/.test(trimmed) ? "" : ".");
}

/** One yes for all of it, so it says how old the ask is and when it goes out too. */
export function bracesText(card: PostCard, [first, ...more]: readonly Note[], now: number): string {
  const words = first ? first.text.replace(/\s+/g, " ") : "";
  const shown = words.length > 60 ? `${words.slice(0, 40)}…${words.slice(-15)}` : words;
  const age = now - card.askedAt > OLD_AFTER_MS ? `Asked ${ageText(card.askedAt, now)}. ` : "";
  const when = !agentPosts(card.site) ? "Copy it" : card.notBefore !== null && card.notBefore > now ? `Post it at ${clockText(card.notBefore, now)},` : "Post it now,";
  return `${age}${when} with ${shown}${more.length > 0 ? ` and ${more.length} more` : ""}, as it stands? The agent will not see ${more.length > 0 ? "them" : "it"}.`;
}
