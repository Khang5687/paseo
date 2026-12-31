import type { SendCard } from "../shared/approval";
import { headline } from "../shared/mail";
import { platformName } from "./notices";
import type { Sends } from "./sends";
import { clockOf, dueAfter } from "./when";

export interface Knock {
  title: string;
  body: string;
  key: string;
  open: { type: "agent"; agentId: string } | { type: "screen"; screenId: string; params: Record<string, string> };
}

/** The first words, enough to know which message it is. */
function firstWords(card: SendCard): string {
  const text = card.messages.map((m) => headline(m).replace(/\s+/g, " ").trim()).find((words) => words !== "");
  const names = card.messages.flatMap((m) => m.attachments.map((a) => a.name));
  if (!text) return names.join(", ");
  return [...text].length > 90 ? `${[...text].slice(0, 90).join("")}…` : text;
}

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?)]$/.test(text) ? "" : ".");

/** What he has to hear about a send right now, or null. The key names the reason, so each is told once. */
function knockFor(card: SendCard, now: number): Knock | null {
  const count = card.messages.length;
  const [what, was, waits, goes] =
    count === 1 ? [card.messages[0]?.mail ? "Email" : "Message", "was", "waits", "It goes"] : [`${count} messages`, "were", "wait", "They go"];
  const name = card.chatName === "self" ? "you" : (card.chatName ?? card.chatId);
  const to = `${what} to ${name}`;
  const say = (why: string, title: string, ...body: string[]) => ({
    ...{ title, body: [card.messages[0]?.mail ? "" : `${platformName(card.platform)}.`, ...body].filter(Boolean).join(" "), key: `${card.id}:${why}` },
    // The card is there too. A tap on the notification opens it and does nothing else.
    open: { type: "screen", screenId: "sends", params: { id: card.id } } as const,
  });
  const words = `"${firstWords(card)}"`;
  if (card.rewritten && (card.state === "waiting" || card.state === "failed")) {
    const key = `rewritten-${card.stateAt}`;
    if (card.rewritten === "no-answer") return say(key, `${to} ${waits} for you`, sentence(card.error ?? "The agent did not edit it"), words);
    return say(key, `The agent edited your ${what.toLowerCase()} to ${name}`, words, "Look at it, then send it.");
  }
  switch (card.state) {
    case "holding": {
      const due = card.due ?? dueAfter(now, card.job ?? { waitMs: 0, anyHour: true });
      const when = due <= now ? "now" : `at ${clockOf(due, now)}`;
      return say("done", `${to} goes out ${when}`, words, due <= now ? "" : "Open it to look or stop it.");
    }
    case "waiting":
      if (card.error) return say(`back-${card.stateAt}`, `${to} ${waits} for you`, sentence(card.error), words);
      if (card.at !== null && card.at <= now) {
        return say("late", `${to} still ${waits} for you`, `It was for ${clockOf(card.at, now)}.`, words);
      }
      // A card in a chat is seen there. One that no chat asked for has to knock.
      return card.agentId ? null : say("new", `${to} ${waits} for you`, words, `${goes} out when you tap Send.`);
    // He sees the end of a send he just tapped on the card itself.
    case "failed":
      if (!card.byItself) return null;
      return say(`failed-${card.stateAt}`, `${to} ${was} not sent`, sentence(card.error ?? "It stopped"), words);
    case "unknown":
      if (!card.byItself) return null;
      return say(`unknown-${card.stateAt}`, `${to} may have gone out`, sentence(card.error ?? "Look in the chat"), words);
    default:
      return null;
  }
}

export type NotifyStatus = "sent" | "suppressed" | "deduplicated" | "rate_limited";
const RETRY_MS = 30 * 1000;

/**
 * Tells the owner about sends that need him while he looks at something else. A finished message starts its
 * countdown only when Paseo took the notification, so this one is tried until it did.
 */
export class Knocks {
  private readonly heard = new Set<string>();
  /** When to try again what Paseo did not take. */
  private readonly retryAt = new Map<string, number>();
  private busy = false;
  private again = false;

  constructor(
    private readonly sends: Sends,
    private readonly notify: (knock: Knock) => Promise<NotifyStatus>,
    private readonly now: () => number = Date.now,
  ) {
    // What was there before the plugin started was told then, except a countdown that never began.
    for (const card of sends.cards()) {
      const knock = knockFor(card, now());
      if (knock && !(card.state === "holding" && card.due === null)) this.heard.add(knock.key);
    }
  }

  async flush(): Promise<void> {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      do {
        this.again = false;
        for (const card of this.sends.cards()) await this.tell(card);
      } while (this.again);
    } finally {
      this.busy = false;
    }
  }

  private async tell(card: SendCard): Promise<void> {
    const knock = knockFor(card, this.now());
    if (!knock || this.heard.has(knock.key) || (this.retryAt.get(knock.key) ?? 0) > this.now()) return;
    let status: NotifyStatus | null = null;
    try {
      status = await this.notify(knock);
    } catch (err) {
      console.error("chatbridge approval: no notification", err);
    }
    if (status === null || status === "rate_limited") {
      this.retryAt.set(knock.key, this.now() + RETRY_MS);
      return;
    }
    this.heard.add(knock.key);
    this.retryAt.delete(knock.key);
    if (card.state === "holding" && card.due === null) await this.sends.ownerTold(card.id);
  }
}
