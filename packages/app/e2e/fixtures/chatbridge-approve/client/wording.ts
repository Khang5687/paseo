import { DONE_LINE_MS, type SendCard } from "../shared/approval";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const APP_NAMES: Record<string, string> = { wa: "WhatsApp", zalo: "Zalo" };

export function appName(card: SendCard): string {
  return APP_NAMES[card.platform] ?? card.platform;
}

export function chatName(card: SendCard): string {
  return card.chatName ?? card.chatId;
}

function plural(count: number, unit: string): string {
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

/** Nothing is left to do on it: one line that says how it ended. */
export function isDone(card: SendCard): boolean {
  return card.state === "sent" || card.state === "allowed";
}

/** The host drops these on its next change; the card's own clock takes the line away on time. */
export function isGone(card: SendCard, now: number): boolean {
  return card.state === "sent" && now - card.stateAt > DONE_LINE_MS;
}

/** The whole card in one line: what a folded or finished one says. */
export function lineText(card: SendCard, now: number): string {
  const to = chatName(card);
  if (card.kind === "allow") {
    if (card.state !== "allowed") return `One later message to ${to} waits for your yes`;
    return `One message to ${to} may go out until ${clockText(card.allowedUntil ?? now, now)}`;
  }
  switch (card.state) {
    case "waiting":
      return `Message to ${to} waits`;
    case "sending":
      return `Sending to ${to}`;
    case "failed":
      return card.partsSent > 0 ? `Only part went out to ${to}` : `Message to ${to} did not go out`;
    case "missed":
      return card.maybeOut ? `Did the message to ${to} go out?` : `Not sent to ${to}`;
    case "unknown":
      return `Did the message to ${to} go out?`;
    default:
      return `Sent ${clockText(card.stateAt, now)} to ${to}`;
  }
}

/** What went wrong, in full. Null while nothing did. */
export function problemText(card: SendCard): string | null {
  const reason = card.error ? ` ${sentence(card.error)}` : "";
  if (card.state === "unknown") {
    return `It may have gone out. Look in ${appName(card)} before you send it again.${reason}`;
  }
  if (card.state === "missed" && card.maybeOut) return `It may have gone out. Look in ${appName(card)}.${reason}`;
  if (card.state !== "failed" && card.state !== "missed") return null;
  if (card.partsSent > 0) {
    return `${card.partsSent} of ${plural(card.parts, "message")} went out, then it stopped.${reason}`;
  }
  return `Not sent.${reason}`;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1) + (/[.!?)]$/.test(trimmed) ? "" : ".");
}
