import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { MAX_ADDRESSES, mailOf } from "./mail";
import { notesIn, type Note } from "./notes";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Sends asked longer ago than this need a second yes, so an old message never goes out by habit. */
export const OLD_AFTER_MS = DAY;
/** How long the "Sent 12:28" line stays. */
export const DONE_LINE_MS = 10 * MINUTE;
/** On one card. More than this he does not read before he taps. */
export const MAX_MESSAGES = 20;
/** Further ahead than this is a slip in the date. */
export const MAX_AHEAD_MS = 365 * DAY;

const attachment = z.object({
  /** Its place in the message's ask. Stays the same when another one is taken off. */
  index: z.number(),
  kind: z.enum(["image", "file"]),
  name: z.string(),
  size: z.number().nullable(),
  /** The plugin's own copy on the host, which is what goes out. Null for a file that comes with the job. */
  path: z.string().nullable(),
  /** Of that copy. A newer file takes the same place and the same path. */
  sha256: z.string().nullable(),
  /** The agent hands it in when its job is done. */
  later: z.boolean(),
});
export type CardAttachment = z.infer<typeof attachment>;

/**
 * - `waiting`: only his tap can send it. `error` says why it came back to him, if it did.
 * - `rewriting`: he wrote notes to the agent in it, and the agent works on them.
 * - `armed`: he said yes ahead of time, and the agent's job is not done yet.
 * - `holding`: the job is done and the message is whole. Goes out at `due` unless he stops it.
 * - `scheduled`: goes out at `due`, the time he tapped.
 * - `sending`: the sender runs.
 * - `sent`: done; the line leaves by itself.
 * - `failed`: something did not go out. Its messages say which.
 * - `unknown`: it may have gone out. Never sent again without the owner saying so.
 * - `declined`, `withdrawn`: he said no, or the agent took it back. Only the Sends page shows them.
 */
export const cardState = z.enum([
  "waiting",
  "rewriting",
  "armed",
  "holding",
  "scheduled",
  "sending",
  "sent",
  "failed",
  "unknown",
  "declined",
  "withdrawn",
]);
export type CardState = z.infer<typeof cardState>;

/** Of one message. A message that sends as several (a text, then a file) can end in part: `partsSent` of `parts`. */
export const messageState = z.enum(["waiting", "sending", "sent", "failed", "unknown"]);
export type MessageState = z.infer<typeof messageState>;

const cardMessage = z.object({
  /** Its place in the ask. Stays the same when another one is removed. */
  index: z.number(),
  /** Of an email: its subject line, an empty line, then its words. */
  text: z.string(),
  /** Set for an email, which is always alone on its card. */
  mail: mailOf.nullable(),
  /** What the agent wrote, when the host holds his words in their place. */
  agentText: z.string().nullable(),
  /** His words with the notes in them, once the agent's edit stands in their place. Until his next yes. */
  beforeRewrite: z.string().nullable(),
  /** He said that the braces in it go out as they stand. */
  asIs: z.boolean(),
  /** The words with their blanks, and what the agent filled in. Null once he wrote words of his own. */
  filled: z.object({ template: z.string(), values: z.record(z.string(), z.string()) }).nullable(),
  /** Without the ones he took off. */
  attachments: z.array(attachment),
  state: messageState,
  partsSent: z.number(),
  parts: z.number(),
});
export type CardMessage = z.infer<typeof cardMessage>;

type Outcome = { state: string; partsSent: number };
/** Nothing of it is out, so sending it cannot double anything. */
export const isUnsent = (m: Outcome): boolean => m.partsSent === 0 && (m.state === "waiting" || m.state === "failed");
/** Nobody knows. Only he can say, or send it a second time. */
export const isUnclear = (m: Outcome): boolean => m.partsSent === 0 && m.state === "unknown";

/** His notes to the agent in one message, by the same rule here and on the host. None once he said yes to the braces as they stand. */
export function openNotes(job: Pick<CardJob, "blanks" | "done"> | null, message: Pick<CardMessage, "text" | "agentText" | "filled" | "asIs">): Note[] {
  const { text, agentText, filled, asIs } = message;
  if (asIs) return [];
  // What the job filled in is no note, whatever it holds. After the job nobody fills a blank any more.
  if (filled) return notesIn({ text: filled.template, agentText }, job?.blanks);
  return notesIn({ text, agentText }, job && !job.done ? job.blanks : []);
}

/** How a no of the project's own check starts, on a card and from a sender. It is asked again at every send. */
export const CHECK_SAID_NO = "the project's own check said no";

/** What he can choose for a send that goes out when a job is done. */
export const jobTerms = z.object({
  /** Between the finished message and the send, for a last look. 0 is at once. */
  waitMs: z.number().int().min(0).max(7 * DAY),
  /** Off: one that would go out in the night waits for the morning. */
  anyHour: z.boolean(),
  /** How long his yes stands. */
  validMs: z.number().int().min(HOUR).max(30 * DAY),
});
export type JobTerms = z.infer<typeof jobTerms>;

const cardJob = jobTerms.extend({
  /** The blanks the agent may fill. He may take some out of the text, and add none. */
  blanks: z.array(z.string()),
  /** The one blank that may hold a short sentence. The others hold a few words. */
  sentence: z.string().nullable(),
  /** The wait the agent would like, when it is not the usual one. A shorter one counts only once he picks it. */
  suggestedWait: z.number().nullable(),
  /** The agent handed in its work, or gave up. From then on it changes nothing any more. */
  done: z.boolean(),
  validUntil: z.number().nullable(),
});
export type CardJob = z.infer<typeof cardJob>;

export const sendCard = z.object({
  id: z.string(),
  platform: z.string(),
  chatName: z.string().nullable(),
  chatId: z.string(),
  profile: z.string(),
  agentId: z.string().nullable(),
  /** In the order they go out, one after another. Without the ones he removed. */
  messages: z.array(cardMessage),
  /** Names exactly this chat, every text and file content in order, and when it goes. A tap carries it back. */
  digest: z.string(),
  askedAt: z.number(),
  /** The time the agent asked for or he picked. */
  at: z.number().nullable(),
  /** Set for a send that waits for a job. */
  job: cardJob.nullable(),
  /** When it goes out by itself. Null on a `holding` one until he was told. */
  due: z.number().nullable(),
  /** The plugin started it at its time. */
  byItself: z.boolean(),
  /** The words he changes are kept once they are out. */
  learn: z.boolean(),
  /** How the agent's last try on his notes ended. Null before, during, and after his next yes. */
  rewritten: z.enum(["done", "no-answer"]).nullable(),
  state: cardState,
  stateAt: z.number(),
  error: z.string().nullable(),
  /** An earlier try may have gone out. */
  maybeOut: z.boolean(),
});
export type SendCard = z.infer<typeof sendCard>;

/** What the CLI calls the owner's own chat. */
export const OWN_CHAT = "self";
/** Heads the card: the person, or "You" for his own chat. */
export const titleOf = ({ chatName, chatId }: Pick<SendCard, "chatName" | "chatId">): string => (chatName === OWN_CHAT ? "You" : (chatName ?? chatId));

/** Goes out by itself, on a yes he gave ahead of time. */
export const isApproved = (state: string): boolean => state === "armed" || state === "holding" || state === "scheduled";
/** Something is left to do, now or later. */
export const isOpen = (state: string): boolean =>
  isApproved(state) || state === "waiting" || state === "rewriting" || state === "sending" || state === "failed" || state === "unknown";
/** Its job is not done, so there is nothing to send yet. */
export const waitsForJob = (card: Pick<SendCard, "job">): boolean => card.job !== null && !card.job.done;

const cardList = z.object({ now: z.number(), cards: z.array(sendCard) });

/** Every open send, pushed on each change. `now` is the host's clock. Read-only. */
export const openCards = defineSubscription({ name: "chatbridge.cards", input: z.object({}), event: cardList });

/** The same and what ended in the last week, for the Sends page. */
export const allCards = defineSubscription({ name: "chatbridge.sends", input: z.object({}), event: cardList });

const change = z.object({
  index: z.number().int().min(0),
  /** His own words, or null for a message he removed. */
  text: z.string().max(65_000).nullable(),
  /** The files he took off, by `index`. */
  without: z.array(z.number().int().min(0)).optional(),
  /** Whom an email goes to, when he changed it. */
  to: z.array(z.string()).max(MAX_ADDRESSES).optional(),
  cc: z.array(z.string()).max(MAX_ADDRESSES).optional(),
});
export type Change = z.infer<typeof change>;

/** Strict: an app from before `changes` sends his edit in another field, and dropping it would send the old words. */
export const decideInput = z.strictObject({
  id: z.string(),
  /**
   * - `send`: now. `when-done`: when the job is done, on `terms`. `later`: at `at`; also changes a scheduled one.
   * - `rewrite`: his words hold notes, and the agent works on them.
   * - `stop`: takes an early yes or the notes back; the card waits for a tap again.
   * - `edit`: he opened (`editing`) or left the words of a scheduled one, so it does not go out under his hands.
   * - `learn`: turns that switch. No answer: whatever he said yes to stays as it is.
   * - `sent-already` settles an unknown outcome; `close` takes a finished card away.
   */
  action: z.enum(["send", "when-done", "later", "rewrite", "stop", "edit", "learn", "decline", "sent-already", "close"]),
  /** The digest of the card that was on screen. A different one is refused. */
  seen: z.string(),
  changes: z.array(change).optional(),
  at: z.number().int().optional(),
  terms: jobTerms.optional(),
  editing: z.boolean().optional(),
  learn: z.boolean().optional(),
  /** His second yes: `old` for a card over a day old, `again` after an unknown outcome, `braces` for braces that are no note. */
  confirm: z.enum(["old", "again", "braces"]).optional(),
  /** The card that was on screen shows From, To and Cc. Without it no email goes out. */
  knowsMail: z.literal(true).optional(),
});
export type DecideInput = z.infer<typeof decideInput>;

/** `gaps`: a blank or a file is still open. `notes`: his words hold a note to the agent. `no-agent`: no chat asked for it. `mail`: an email without a subject or a good address. */
export const refusal = z.enum([
  "gone",
  "changed",
  "files",
  "confirm-old",
  "confirm-again",
  "empty",
  "mail",
  "gaps",
  "notes",
  "no-agent",
  "past",
  "not-owner",
]);
export type Refusal = z.infer<typeof refusal>;

/** The only way to answer a card. Called by the card's buttons. */
export const decideCard = defineRpc({
  name: "chatbridge.decide",
  input: decideInput,
  output: z.object({ ok: z.boolean(), reason: refusal.nullable() }),
});

/** A picture on a card, small enough to travel to the phone. Null means: show the file name only. */
export const previewImage = defineRpc({
  name: "chatbridge.preview",
  input: z.object({ id: z.string(), message: z.number().int().min(0), index: z.number().int().min(0) }),
  output: z.object({ uri: z.string().nullable() }),
});
