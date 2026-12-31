// What a send holds, and the fingerprints of it. Nothing here changes a record.
import { blanksOf, splitBlanks } from "../shared/blanks";
import { isUnclear, isUnsent, openNotes, type SendCard } from "../shared/approval";
import { EMAIL, splitMail, type Mail } from "../shared/mail";
import type { Note } from "../shared/notes";
import { digestOf, hashParts, type SendBinding } from "./digest";
import { filesOf, type SendMessage, type SendRecord } from "./store";

/** Unambiguous for any strings in it. */
const hashOf = (value: unknown): string => hashParts([JSON.stringify(value)]);

const outcome = (m: SendMessage) => ({ state: m.state, partsSent: m.msgIds.length });
export const isUnsentMessage = (m: SendMessage): boolean => isUnsent(outcome(m));
export const isUnclearMessage = (m: SendMessage): boolean => isUnclear(outcome(m));
/** Its words. The subject of an email is not one of them. */
const bodyOf = ({ text, mail }: Pick<SendMessage, "text" | "mail">): string => (mail ? (splitMail(text)?.body ?? "") : text);
export const isEmpty = (m: Pick<SendMessage, "text" | "mail" | "attachments">): boolean => bodyOf(m).trim() === "" && filesOf(m).length === 0;
export const keptOf = (r: SendRecord): SendMessage[] => r.messages.filter((m) => m.state !== "removed");

const mailParts = ({ from, to, cc, thread, signature }: Mail) => [
  ...[from, to, cc],
  thread && [thread.id, thread.from, thread.at, thread.text],
  signature && [signature.text],
];

/** What is asked for: the chat, and every message in order with its blanks and files. */
export function contentDigest(r: SendRecord): string {
  return hashOf([
    ...[r.platform, r.ref, r.chatId, r.chatName, r.profile],
    r.job && [r.job.blanks, r.job.sentence],
    keptOf(r).map((m) => [
      ...[r.messages.indexOf(m), m.text, m.filled && [m.filled.template, Object.entries(m.filled.values).sort()]],
      filesOf(m).map((a) => [a.kind, a.name, a.sha256, a.later]),
      ...(m.mail ? [mailParts(m.mail)] : []),
    ]),
  ]);
}

/** Field by field: the order of keys in an object changes when it is read back. */
const planOf = ({ state, at, due, job }: SendRecord) => [
  ...[state, at, due],
  job && [job.waitMs, job.anyHour, job.validMs, job.suggestedWait, job.done, job.validUntil],
];

/**
 * What was on the screen. How far each message got counts too, and so do the attempts: "Send again" for the
 * first try is no yes to a third one. An edit of the agent is a new screen, whatever words it brings.
 */
export function screenDigest(r: SendRecord): string {
  return hashOf([contentDigest(r), planOf(r), r.error, r.attempts, r.rounds, r.messages.map((m) => m.state)]);
}

/** What an early yes covers: all he saw, and when it goes. */
export function yesDigest(r: SendRecord): string {
  return hashOf([contentDigest(r), planOf(r), r.agentId, r.attempts, r.messages.map((m) => m.state)]);
}

/** What goes out besides the words and the files of an email. */
export interface MailBinding {
  from: string;
  to: readonly string[];
  cc: readonly string[];
  /** The thread it answers in. */
  thread: string | null;
  /** The box adds his signature. */
  signature: boolean;
}
export type Binding = SendBinding & { mail?: MailBinding };

export const mailBinding = ({ from, to, cc, thread, signature }: Mail): MailBinding => ({ from, to, cc, thread: thread?.id ?? null, signature: signature !== null });

/** Fingerprint of what one token is good for. */
export function bindingDigest({ mail, ...rest }: Binding): string {
  return mail ? hashOf([digestOf(rest), mail.from, mail.to, mail.cc, mail.thread, mail.signature]) : digestOf(rest);
}

export function bindingOf(r: Pick<SendRecord, "platform" | "chatId">, m: SendMessage): Binding {
  const marks = (kind: "image" | "file") =>
    filesOf(m).flatMap((a) => (a.kind === kind ? [{ name: a.name, sha256: a.sha256 ?? "" }] : []));
  return { platform: r.platform, chatId: r.chatId, text: m.text, images: marks("image"), files: marks("file"), ...(m.mail ? { mail: mailBinding(m.mail) } : {}) };
}

export function pathsOf(messages: readonly SendMessage[]): { images: string[]; files: string[] } {
  const paths = (kind: "image" | "file") =>
    messages.flatMap(filesOf).flatMap((a) => (a.kind === kind && a.path ? [a.path] : []));
  return { images: paths("image"), files: paths("file") };
}

/** WhatsApp puts the text under the first picture; Zalo sends it as a message of its own. An email is one thing. */
export function partCount(platform: string, m: Pick<SendMessage, "text" | "attachments">): number {
  if (platform === EMAIL) return 1;
  const files = filesOf(m);
  const captioned = platform === "wa" && files.some((a) => a.kind === "image");
  return files.length + (m.text.trim() !== "" && !captioned ? 1 : 0);
}

/** The blanks of the job that still stand open in a message. */
export function openBlanks(r: SendRecord, m: Pick<SendMessage, "text" | "filled">): string[] {
  if (!r.job) return [];
  const { blanks } = r.job;
  const whole = m.filled && Object.keys(m.filled.values);
  // After the fill his words count as they stand, and a filled-in value may look like a blank.
  const names = whole
    ? splitBlanks(m.filled?.template ?? "").flatMap(({ blank }) => (blank !== null && !whole.includes(blank) ? [blank] : []))
    : blanksOf([m.text]);
  return [...new Set(names)].filter((name) => blanks.includes(name));
}

/** What a send still lacks, in words. Empty when it can go out. */
export function gapsOf(r: SendRecord, messages: readonly SendMessage[] = keptOf(r)): string[] {
  return messages.flatMap((m) => [
    ...openBlanks(r, m).map((name) => `{${name}}`),
    ...filesOf(m).flatMap((a) => (a.path === null ? [a.name] : [])),
  ]);
}

/** The owner's notes to the agent in a message. With one of these it never goes out. */
export const notesOf = (r: SendRecord, m: SendMessage): Note[] => openNotes(r.job, { ...m, agentText: m.originalText });

export function toCard(r: SendRecord): SendCard {
  return {
    ...{ id: r.id, platform: r.platform, chatName: r.chatName, chatId: r.chatId, profile: r.profile, agentId: r.agentId },
    messages: r.messages.flatMap(({ text, mail, originalText, beforeRewrite, asIs, filled, attachments, state, msgIds, parts }, index) =>
      state === "removed"
        ? []
        : [
            {
              ...{ index, text, mail, agentText: originalText, beforeRewrite, asIs, filled, state, parts, partsSent: msgIds.length },
              attachments: attachments.flatMap(({ off, kind, name, size, path, sha256, later }, at) =>
                off ? [] : [{ index: at, kind, name, size, path, sha256, later }],
              ),
            },
          ],
    ),
    digest: screenDigest(r),
    ...{ askedAt: r.askedAt, at: r.at, job: r.job, due: r.due, byItself: r.byItself, learn: r.learn, rewritten: r.rewrite?.ended ?? null },
    ...{ state: r.state, stateAt: r.stateAt, error: r.error, maybeOut: r.messages.some((m) => m.maybeOut) },
  };
}
