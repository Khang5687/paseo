import { isApproved, isUnsent } from "../shared/approval";
import { EMAIL } from "../shared/mail";
import { noteWords } from "../shared/notes";
import { gapsOf, notesOf, openBlanks } from "./content";
import { REWRITE_MS, editCommand, notedOf } from "./rewrite";
import { filesOf } from "./store";
import type { SendMessage, SendRecord } from "./store";
import type { Sends } from "./sends";
import { clockOf } from "./when";

const PLATFORM: Record<string, string> = { wa: "WhatsApp", zalo: "Zalo", [EMAIL]: "email" };
const GIVE_UP_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 30 * 1000;

export const platformName = (platform: string): string => PLATFORM[platform] ?? platform;

/** In quotes and on one line, so a chat's name never reads as chatbridge's own sentence. */
const chatOf = (r: SendRecord): string => (r.chatName === null ? r.chatId : JSON.stringify(r.chatName));
/** Which send, and where it goes. */
const whereOf = (r: SendRecord): string => (r.platform === EMAIL ? `${chatOf(r)} by email from ${r.chatId}` : `${chatOf(r)} on ${platformName(r.platform)}`);
/** Where somebody sees whether an unclear one is out. */
const check = (r: SendRecord): string => (r.platform === EMAIL ? `Check the Sent folder of ${r.chatId}` : "Check the chat");

const editOf = (m: SendMessage): string => `You wrote:\n${m.originalText}\n\nWhat went out:\n${m.text}`;

/** Files he took off, so the agent does not think they went out. */
const leftOut = (m: SendMessage): string => {
  const names = m.attachments.flatMap((a) => (a.off ? [a.name] : []));
  return names.length > 0 ? `\nThe owner took off ${names.join(", ")}, so it did not go out.` : "";
};

/** The people he changed, so the agent knows who has it. */
const whomOf = ({ mail }: SendMessage): string =>
  [
    ...(mail?.agentTo ? [`\nThe owner changed To. You asked for ${mail.agentTo.join(", ")}. It says ${mail.to.join(", ")}.`] : []),
    ...(mail?.agentCc ? [`\nThe owner changed Cc. You asked for ${mail.agentCc.join(", ") || "none"}. It says ${mail.cc.join(", ") || "none"}.`] : []),
  ].join("");

/** How each message of a set ended, by its place in the ask. */
function messageLines(r: SendRecord): string {
  const lines = r.messages.map((m) => {
    if (m.state === "removed") return `the owner removed it, so it was not sent. You wrote:\n${m.originalText ?? m.text}`;
    if (m.state === "sent") return (m.originalText === null ? "sent" : `sent, with the owner's text. ${editOf(m)}`) + leftOut(m);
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
  const what = `The ${r.messages.length} messages to ${chatOf(r)} on ${platformName(r.platform)} (id ${r.id})`;
  const told = (text: string): string => `${what} ${text}${messageLines(r)}`;
  switch (r.state) {
    case "sent": {
      const asWritten = r.messages.every((m) => m.state === "sent" && m.originalText === null && leftOut(m) === "");
      return r.byItself ? null : told(asWritten ? "were sent." : "are done. The owner changed them on the card.");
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
    case "withdrawn":
      return r.error && told(`stopped and their card is gone: ${r.error}. Ask again only for what is not in the chat.`);
    default:
      return null;
  }
}

/** What he changed before anything went out, for the agent that wrote it. */
function changesOf(r: SendRecord): string {
  const lines = r.messages.flatMap((m, index) => {
    const which = r.messages.length > 1 ? `Message ${index + 1}: ` : "";
    if (m.state === "removed") return [`${which}he removed it, so it will not go out.`];
    const off = m.attachments.flatMap((a) => (a.off ? [a.name] : []));
    return [
      ...(m.originalText === null ? [] : [`${which}he changed the text. You wrote:\n${m.originalText}\n\nNow it says:\n${m.text}`]),
      ...(off.length > 0 ? [`${which}he took off ${off.join(", ")}.`] : []),
    ];
  });
  return lines.map((line) => `\n${line}`).join("") + r.messages.map(whomOf).join("");
}

/** A file name can hold anything, also what a shell would run. */
const inShell = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'"'"'`)}'`);

/** The command that hands in the work, with what is open. */
function fillCommand(r: SendRecord): string {
  const open = r.messages.filter((m) => m.state !== "removed");
  const blanks = [...new Set(open.flatMap((m) => openBlanks(r, m)))].map((name) => ` --set ${JSON.stringify(`${name}=...`)}`);
  const files = open.flatMap(filesOf).flatMap((a) => (a.path === null ? [` --file ${inShell(`.../${a.name}`)}`] : []));
  return ["chat fill ", r.id, ...blanks, ...files].join("");
}

/** A yes for later, and the end of one. */
function earlyNoticeFor(r: SendRecord): string {
  const count = r.messages.length;
  const what = `${count > 1 ? `The ${count} messages` : "The message"} to ${whereOf(r)} (id ${r.id})`;
  if (r.state === "armed") {
    const until = clockOf(r.job?.validUntil ?? 0, r.stateAt);
    return `The owner said yes ahead of time, until ${until}. ${what}: when the job is done, run\n${fillCommand(r)}\nIt goes out by itself after his wait. Anything that does not fit the blanks asks him again.${changesOf(r)}`;
  }
  if (r.state === "scheduled") {
    return `${what} will go out at ${clockOf(r.due ?? 0, r.stateAt)}: the owner said yes. Do not send it again.${changesOf(r)}`;
  }
  const more = r.job && !r.job.done && gapsOf(r).length > 0 ? ` When the job is done, still run\n${fillCommand(r)}` : "";
  const why = r.error ? `his early yes is over: ${r.error}` : "the owner stopped it";
  return `${what} did not go out: ${why}. The card waits for his tap, so do not ask for it a second time.${more}`;
}

/** His notes, and how to hand in the edit. */
function rewriteNoticeFor(r: SendRecord): string {
  const noted = notedOf(r);
  const each = noted.map(({ message, number }) => {
    const which = r.messages.length > 1 ? `Message ${number}, with his notes in it` : "The text, with his notes in it";
    const notes = notesOf(r, message).map((note, at) => `${at + 1}. ${noteWords(note) || "(empty: fill in what fits there)"}`);
    return `${which}:\n${message.text}\n\nThe notes:\n${notes.join("\n")}\n\nHand it in:\n${editCommand(r, number)}`;
  });
  const blanks = [...new Set(noted.flatMap(({ message }) => openBlanks(r, message)))].map((name) => `{${name}}`);
  return [
    `The owner wants you to edit the ${r.messages.length > 1 ? "messages" : "message"} to ${whereOf(r)} (id ${r.id}). Nothing went out, and nothing will until he taps again. He wrote notes to you inside the text, in {braces}.`,
    ...each,
    `Write the whole text into a file: do what each note asks and leave the note out, braces too. ${r.platform === EMAIL ? "Keep the first line, `Subject: ...`, and the empty line after it. You cannot change To or Cc. " : ""}Every word outside the notes is his and stays as it is, unless a note asks for a change there.${blanks.length > 0 ? ` The job's blanks stay blanks: ${blanks.join(", ")}.` : ""} Hand it in within ${REWRITE_MS / 60_000} minutes; then the card shows him what you changed. Do not ask for the send again.`,
  ].join("\n\n");
}

/** What the asking agent hears when a send changes, or null when it already knows. */
export function noticeFor(r: SendRecord): string | null {
  const [message, ...more] = r.messages;
  if (r.state === "rewriting") return rewriteNoticeFor(r);
  if (r.state === "waiting" || isApproved(r.state)) return earlyNoticeFor(r);
  if (!message || more.length > 0) return setNoticeFor(r);
  const what = `The message to ${whereOf(r)} (id ${r.id})`;
  const edited = message.originalText === null ? "" : `\nThe owner changed the text on the card.\n${editOf(message)}`;
  const partly = message.msgIds.length > 0;
  switch (r.state) {
    case "sent":
      // The agent heard of the yes, and of his words, when he gave it.
      return r.byItself ? null : `${what} was sent.${edited}${whomOf(message)}${leftOut(message)}`;
    case "declined":
      return `${what} was NOT sent: the owner tapped "Don't send". Do not send it again unless he asks.`;
    case "failed":
      return partly
        ? `${what} went out only in part: ${message.msgIds.length} of ${message.parts} messages, in the order text, pictures, files. Then: ${r.error}. Ask for a new send with only the missing parts.`
        : `${what} was NOT sent: ${r.error}. The card stays up with "Try again", so do not ask for it a second time.`;
    case "unknown":
      return `${what} may or may not have gone out${partly ? ` (${message.msgIds.length} of ${message.parts} messages did)` : ""}: ${r.error}. ${check(r)} before you do anything. The owner settles it on the card; do not ask for it a second time.`;
    case "withdrawn":
      if (!r.error) return null;
      return message.maybeOut
        ? `${what} may or may not have gone out, and its card is gone: ${r.error}. ${check(r)} before you ask for it again.`
        : `${what} was NOT sent and its card is gone: ${r.error}. If it still has to go out, ask for it again.`;
    default:
      return null;
  }
}

/** The start of a tag that agents and hooks trust. Words from outside, like a chat's name or a message, may hold one. */
const TRUSTED_TAG = /<(?=[\s/\p{Cf}]*(?:system|paseo))/giu;

/**
 * The form Paseo and the hooks know as "a script wrote this". Without it the text would count as the owner's
 * own words, and a "Q2 yes" inside a message he edited would answer an open question.
 */
export function asScriptMessage(text: string): string {
  return `<system-agent-home kind="script">\nFrom chatbridge: ${text.replace(TRUSTED_TAG, "&lt;")}\n</system-agent-home>`;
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
            const heard = await this.agents.tell(record.agentId, asScriptMessage(notice.text), `chatbridge-${notice.id}`);
            this.sends.told(record, notice.id);
            if (!heard) await this.sends.agentGone(record.id);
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
