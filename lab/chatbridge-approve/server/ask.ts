// From what an agent asks for to the record of a new send.
import { basename } from "node:path";
import { type Change, type JobTerms, type Refusal } from "../shared/approval";
import { blanksOf } from "../shared/blanks";
import { EMAIL, addressFault, sameList, shortTo, splitMail, subjectOf, type Mail } from "../shared/mail";
import { isEmpty, isUnclearMessage, isUnsentMessage, partCount } from "./content";
import type { Attachment, SendMessage, SendRecord } from "./store";

export interface MessageRequest {
  text: string;
  images: string[];
  files: string[];
  /** Names of the files that come with the job. */
  later: string[];
  /** Set for an email. Its box and his signature come from the box itself, never from the agent. */
  mail?: Pick<Mail, "from" | "to" | "cc" | "thread" | "signature">;
}

export interface SendRequest {
  platform: string;
  ref: string;
  chatId: string;
  chatName: string | null;
  profile: string;
  agentId: string | null;
  /** The time the agent proposes. */
  at: number | null;
  /** Set for a send that goes out when the agent's job is done. */
  job: { sentence: string | null; waitMs: number | null } | null;
  messages: MessageRequest[];
}

export type Stage = (message: number, index: number, kind: Attachment["kind"], from: string) => Attachment;

export function checkJob(req: SendRequest): void {
  const later = req.messages.flatMap((m) => m.later);
  if (!req.job) {
    if (later.length > 0) throw new Error("a file that comes later needs --when-done");
    return;
  }
  if (req.at !== null) throw new Error("--when-done and --at do not go together");
  if (new Set(later).size < later.length) throw new Error("two files that come later have the same name");
  const { sentence } = req.job;
  if (sentence !== null && !blanksOf(req.messages.map((m) => m.text)).includes(sentence)) {
    throw new Error(`the text has no blank {${sentence}}`);
  }
}

/**
 * Signs that an email would carry and the card cannot show: control signs, those that turn the reading direction, and
 * letters with no shape. The joiners in emoji and in some scripts are none of them.
 */
const HIDDEN = /[\0-\x08\x0b-\x1f\x7f-\x9f\ufff9-\ufffb\p{Cs}]|(?![\u200c\u200d\ufe0e\ufe0f])\p{Default_Ignorable_Code_Point}/u;

export const isPlainName = (name: string): boolean =>
  name.length > 0 && name.length <= 200 && !/[/\p{C}\p{Zl}\p{Zp}]/u.test(name) && !HIDDEN.test(name) && name !== "." && name !== "..";

/** Throws when an agent wrote what the owner would not see. */
export function checkShows(text: string): void {
  const found = HIDDEN.exec(text)?.[0];
  if (found === undefined) return;
  const sign = `U+${(found.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
  throw new Error(`the text holds a sign that nobody can see (${sign}). Take it out`);
}

/** Of an email: what would only show when it is too late. */
export function checkMail({ platform, messages }: SendRequest): void {
  for (const { text, mail, images, files, later } of messages) {
    if ((platform === EMAIL) !== (mail !== undefined) || (mail && messages.length > 1)) throw new Error("an email needs a card of its own");
    if (!mail) continue;
    if (!subjectOf(asShown(text))) throw new Error("the email has no subject");
    if (!splitMail(text)?.body.trim() && images.length + files.length + later.length === 0) throw new Error("nothing to send");
    checkShows(text);
    const odd = [...images, ...files].map((path) => basename(path)).find((name) => !isPlainName(name));
    if (odd !== undefined) throw new Error(`${JSON.stringify(odd)} is no plain file name. Whoever gets the email sees it, so give the file another one`);
    const fault = addressFault(mail.to, mail.cc);
    if (fault !== null) throw new Error(fault);
  }
}

/** Nobody sees white space at the end, so it is no part of a text: not on the card, not in his yes, not in the send. */
export const asShown = (text: string): string => text.trimEnd();

const isPictureName = (name: string): boolean => /\.(png|jpe?g)$/i.test(name);

/** Its kind is settled here, by its name, so he says yes to a photo or to a file and that is what goes out. */
const comesLater = (name: string): Attachment => ({
  kind: isPictureName(name) ? "image" : "file",
  name,
  from: "",
  fromMark: null,
  path: null,
  size: null,
  sha256: null,
  later: true,
  off: false,
});

export function newRecord(id: string, req: SendRequest, stage: Stage, terms: JobTerms, now: number): SendRecord {
  const { job, messages, ...asked } = req;
  const to = messages[0]?.mail?.to;
  return {
    ...asked,
    ...(to ? { chatName: shortTo(to) } : {}),
    v: 3,
    id,
    messages: messages.map(({ text: written, images, files, later, mail }, message) => {
      const text = asShown(written);
      const promised = later.map(comesLater);
      // Pictures first, as they go out. The place of each in this list is also its folder on the disk.
      const pictures = [
        ...images.map((path, index) => stage(message, index, "image", path)),
        ...promised.filter(({ kind }) => kind === "image"),
      ];
      const attachments = [
        ...pictures,
        ...files.map((path, index) => stage(message, pictures.length + index, "file", path)),
        ...promised.filter(({ kind }) => kind === "file"),
      ];
      return {
        text,
        mail: mail ? { ...mail, agentTo: null, agentCc: null } : null,
        attachments,
        originalText: null,
        beforeRewrite: null,
        notes: [],
        asIs: false,
        filled: null,
        state: "waiting",
        attempt: null,
        maybeOut: false,
        error: null,
        msgIds: [],
        parts: partCount(req.platform, { text, attachments }),
      };
    }),
    job: job && {
      ...terms,
      // Less time to stop it than he is used to is his to choose, on the card.
      waitMs: Math.max(job.waitMs ?? 0, terms.waitMs),
      suggestedWait: job.waitMs === terms.waitMs ? null : job.waitMs,
      blanks: blanksOf(messages.map((m) => m.text)),
      sentence: job.sentence,
      done: false,
      validUntil: null,
    },
    askedAt: now,
    due: null,
    editingSince: null,
    state: "waiting",
    stateAt: now,
    rewrite: null,
    rounds: 0,
    attempts: 0,
    error: null,
    closed: false,
    byItself: false,
    learn: true,
    notices: [],
  };
}

/** Whom he sends it to instead. */
function changeTo(record: SendRecord, mail: Mail, to = mail.to, cc = mail.cc): void {
  const before = { to: mail.agentTo ?? mail.to, cc: mail.agentCc ?? mail.cc };
  Object.assign(mail, {
    ...{ to, cc },
    agentTo: sameList(before.to, to) ? null : before.to,
    agentCc: sameList(before.cc, cc) ? null : before.cc,
  });
  record.chatName = shortTo(to);
}

const isWhole = ({ text, mail }: SendMessage): boolean => mail === null || (subjectOf(text) !== "" && addressFault(mail.to, mail.cc) === null);

/** Puts his edits into the record. A refusal leaves it half changed: the caller puts it back. */
export function applyChanges(record: SendRecord, changes: readonly Change[]): Refusal | null {
  for (const { index, text: written, without = [], to, cc } of changes) {
    const message = record.messages[index];
    if (!message || !isUnsentMessage(message)) return "changed";
    if (written === null) {
      message.state = "removed";
      continue;
    }
    const text = asShown(written);
    for (const at of without) {
      const file = message.attachments[at];
      if (!file) return "changed";
      file.off = true;
    }
    if (text !== message.text) {
      message.originalText ??= message.text;
      message.text = text;
      Object.assign(message, { filled: null, asIs: false });
      if (message.originalText === text) message.originalText = null;
    }
    if (message.mail) changeTo(record, message.mail, to, cc);
    else if (to ?? cc) return "changed";
    message.parts = partCount(record.platform, message);
  }
  const kept = record.messages.filter(isUnsentMessage);
  if (kept.some(isEmpty)) return "empty";
  if (!kept.every(isWhole)) return "mail";
  return kept.length === 0 && !record.messages.some(isUnclearMessage) ? "empty" : null;
}
