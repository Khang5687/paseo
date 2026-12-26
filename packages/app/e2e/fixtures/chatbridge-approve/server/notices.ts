import { isUnsent } from "../shared/approval";
import type { SendMessage, SendRecord } from "./store";
import type { Sends } from "./sends";

const PLATFORM: Record<string, string> = { wa: "WhatsApp", zalo: "Zalo" };
const GIVE_UP_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 30 * 1000;

export const platformName = (platform: string): string => PLATFORM[platform] ?? platform;

const editOf = (m: SendMessage): string => `You wrote:\n${m.originalText}\n\nWhat went out:\n${m.text}`;

/** How each message of a set ended, by its place in the ask. */
function messageLines(r: SendRecord): string {
  const lines = r.messages.map((m) => {
    if (m.state === "removed") return `the owner removed it, so it was not sent. You wrote:\n${m.originalText ?? m.text}`;
    if (m.state === "sent") return m.originalText === null ? "sent" : `sent, with the owner's text. ${editOf(m)}`;
    if (m.msgIds.length > 0 && m.state === "unknown") {
      return `${m.msgIds.length} of ${m.parts} parts went out, in the order text, pictures, files. The next one may or may not have gone out: ${m.error}`;
    }
    if (m.msgIds.length > 0) {
      return `went out only in part: ${m.msgIds.length} of ${m.parts}, in the order text, pictures, files. Then: ${m.error}`;
    }
    if (m.maybeOut) return `may or may not have gone out${m.error ? `: ${m.error}` : ""}`;
    return `NOT sent${m.error ? `: ${m.error}` : ""}`;
  });
  return lines.map((line, index) => `\n${index + 1}. ${line}`).join("");
}

/** What the asking agent hears when several messages on one card change, or null when it already knows. */
function setNoticeFor(r: SendRecord): string | null {
  const what = `The ${r.messages.length} messages to ${r.chatName ?? r.chatId} on ${platformName(r.platform)} (id ${r.id})`;
  const told = (text: string): string => `${what} ${text}${messageLines(r)}`;
  switch (r.state) {
    case "sent": {
      const asWritten = r.messages.every((m) => m.state === "sent" && m.originalText === null);
      return r.qid && asWritten ? null : told(asWritten ? "were sent." : "are done. The owner changed them on the card.");
    }
    case "declined":
      return told(`will not go out any further: the owner tapped "Don't send". Do not send the rest again unless he asks.`);
    case "failed":
      return r.messages.some((m) => isUnsent({ state: m.state, partsSent: m.msgIds.length }))
        ? told(`stopped: ${r.error}. The owner can send the rest from the card, so do not ask for it a second time.`)
        : told(
            r.messages.some((m) => m.state === "unknown")
              ? "went out only in part, and nobody can say how much. Check the chat before you ask for the rest of it."
              : "went out only in part. Ask for a new send with only the missing parts.",
          );
    case "unknown":
      return told(
        `stopped, and one may or may not have gone out: ${r.error}. Check the chat before you do anything. The owner settles it on the card; do not ask for it a second time.`,
      );
    case "missed":
      return r.messages.some((m) => m.maybeOut)
        ? `${what} were queued with --at and may or may not have gone out: ${r.error}. Check the chat before you ask for them again.`
        : `${what} were queued with --at and were NOT sent at their planned time: ${r.error}. The owner sees that on a card, but he cannot send them from there. If they still have to go out, put right what was wrong and ask for them again.`;
    case "withdrawn":
      return r.error && told(`stopped and their card is gone: ${r.error}. Ask again only for what is not in the chat.`);
    default:
      return null;
  }
}

/** What the asking agent hears when a send changes, or null when it already knows. */
export function noticeFor(r: SendRecord): string | null {
  const [message, ...more] = r.messages;
  if (!message || more.length > 0) return setNoticeFor(r);
  const what = `${r.kind === "allow" ? "The allowance" : "The message"} to ${r.chatName ?? r.chatId} on ${platformName(r.platform)} (id ${r.id})`;
  const edited = message.originalText === null ? "" : `\nThe owner changed the text on the card.\n${editOf(message)}`;
  const partly = message.msgIds.length > 0;
  switch (r.state) {
    case "sent":
      // A queued send that went out as written is what the agent already expects.
      // The command that used an allow-once tap prints this end itself.
      return (r.qid || r.ahead) && !edited ? null : `${what} was sent.${edited}`;
    case "allowed":
      return `${what} is given: one send of exactly this within 24 hours. Run the same command without --allow-once when it is ready.`;
    case "declined":
      return `${what} was NOT sent: the owner tapped "Don't send". Do not send it again unless he asks.`;
    case "failed":
      return partly
        ? `${what} went out only in part: ${message.msgIds.length} of ${message.parts} messages, in the order text, pictures, files. Then: ${r.error}. Ask for a new send with only the missing parts.`
        : `${what} was NOT sent: ${r.error}. The card stays up with "Try again", so do not ask for it a second time.`;
    case "unknown":
      return `${what} may or may not have gone out${partly ? ` (${message.msgIds.length} of ${message.parts} messages did)` : ""}: ${r.error}. Check the chat before you do anything. The owner settles it on the card; do not ask for it a second time.`;
    case "missed":
      if (message.maybeOut) {
        return `${what} was queued with --at and may or may not have gone out: ${r.error}. Check the chat before you ask for it again.`;
      }
      return `${what} was queued with --at and was NOT sent at its planned time: ${r.error}. The owner sees that on a card, but he cannot send it from there. If it still has to go out, put right what was wrong and ask for it again.`;
    case "withdrawn":
      if (!r.error) return null;
      return message.maybeOut
        ? `${what} may or may not have gone out, and its card is gone: ${r.error}. Check the chat before you ask for it again.`
        : `${what} was NOT sent and its card is gone: ${r.error}. If it still has to go out, ask for it again.`;
    default:
      return null;
  }
}

/**
 * The form Paseo and the hooks know as "a script wrote this". Without it the text would count as the owner's
 * own words, and a "Q2 yes" inside a message he edited would answer an open question.
 */
export function asScriptMessage(text: string): string {
  return `<system-agent-home kind="script">\nFrom chatbridge: ${text.replaceAll("</system-agent-home>", "")}\n</system-agent-home>`;
}

export interface AgentLine {
  /** False when nobody is there to hear it: archived or gone. */
  tell(agentId: string, text: string, messageId: string): Promise<boolean>;
}

/** Delivers the notices one by one, and tries again until each one arrived or is a day old. */
export class NoticeRunner {
  private busy = false;
  private again = false;
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly sends: Sends,
    private readonly agents: AgentLine,
    private readonly now: () => number = Date.now,
  ) {}

  async flush(): Promise<void> {
    if (this.stopped) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    let failed = false;
    try {
      do {
        this.again = false;
        failed = false;
        for (const { record, notice } of this.sends.untold()) {
          if (this.stopped) return;
          if (!record.agentId || this.now() - notice.at > GIVE_UP_MS) {
            this.sends.told(record, notice.id);
            continue;
          }
          try {
            // The id makes a second try after a crash the same message, not another one.
            await this.agents.tell(record.agentId, asScriptMessage(notice.text), `chatbridge-${notice.id}`);
            this.sends.told(record, notice.id);
          } catch (err) {
            failed = true;
            console.error(`chatbridge approval: agent ${record.agentId} not told yet`, err);
          }
        }
      } while (this.again);
    } finally {
      this.busy = false;
    }
    if (failed && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush();
      }, RETRY_MS);
      this.timer.unref();
    }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
