// An email on a card. Its text starts with the subject, so blanks, notes and his edits work there as in the words.
import { z } from "zod";

export const EMAIL = "email";
/** All files of one email together. Gmail takes no more. */
export const MAIL_FILES_MAX_BYTES = 25_000_000;
export const MAX_ADDRESSES = 50;

const threadOf = z.object({
  /** Gmail's id of the thread the answer goes into. */
  id: z.string(),
  /** Who wrote the mail it answers, when, and its first lines, as the agent gave them. */
  from: z.string(),
  at: z.number(),
  text: z.string(),
});

export const mailOf = z.object({
  /** The address of the box it leaves from. */
  from: z.string(),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  /** Whom the agent asked for, once the owner changed it. */
  agentTo: z.array(z.string()).nullable(),
  agentCc: z.array(z.string()).nullable(),
  thread: threadOf.nullable(),
  /** The box adds his signature. `text`: the copy kept at its setup, null when there is none. Null: no signature. */
  signature: z.object({ text: z.string().nullable() }).nullable(),
});
export type Mail = z.infer<typeof mailOf>;

const HEAD = "Subject: ";
/** What a line break is on some screen, and no word of a subject. */
const LINE_ENDS = /[\r\n\v\f\u0085\u2028\u2029]+/g;

export interface MailWords {
  subject: string;
  body: string;
}

export const joinMail = ({ subject, body }: MailWords): string => `${HEAD}${subject.replace(LINE_ENDS, " ")}\n\n${body}`;

/** Null when it does not start with a subject and an empty line. */
export function splitMail(text: string): MailWords | null {
  const found = /^Subject: ?([^\r\n\v\f\u0085\u2028\u2029]*)(?:\n(?:\n|$)|$)/.exec(text);
  return found && { subject: found[1] ?? "", body: text.slice(found[0].length) };
}

/** Empty when it has none, and then it does not go out. */
export const subjectOf = (text: string): string => splitMail(text)?.subject.trim() ?? "";
/** What one line about a message starts with. */
export const headline = ({ text, mail }: { text: string; mail: Mail | null }): string => (mail && subjectOf(text)) || text;

/** Plain ASCII only, so no letter that looks like another one gets into an address. */
const ADDRESS = /^[A-Za-z0-9!#$%&'*+/=?^_`|~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`|~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
export const isAddress = (word: string): boolean => word.length <= 254 && ADDRESS.test(word);

/** What he typed, as addresses: one on each line, or with commas, spaces, or a name before <it>. Wrong ones stay in. */
export function addressesIn(typed: string): string[] {
  const words = typed.split(/[,;\n]/).flatMap((part) => {
    const inside = /<([^<>]*)>\s*$/.exec(part);
    return inside ? [(inside[1] ?? "").trim()] : part.split(/\s+/);
  });
  const known = new Set<string>();
  return words.filter((word) => word !== "" && !known.has(word.toLowerCase()) && known.add(word.toLowerCase()));
}

/** What is wrong with who it goes to, in words. Null when nothing is. */
export function addressFault(to: readonly string[], cc: readonly string[]): string | null {
  const wrong = [...to, ...cc].find((word) => !isAddress(word));
  if (wrong !== undefined) return `${wrong} is not an email address`;
  if (to.length === 0) return "It has no address in To";
  return to.length + cc.length > MAX_ADDRESSES ? `It goes to ${to.length + cc.length} addresses, and ${MAX_ADDRESSES} is the most` : null;
}

/** Who it goes to, short: what other sends show as the name of the chat. */
export const shortTo = (to: readonly string[]): string => (to.length > 1 ? `${to[0]} and ${to.length - 1} more` : (to[0] ?? "nobody"));
export const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((word, at) => word === b[at]);
