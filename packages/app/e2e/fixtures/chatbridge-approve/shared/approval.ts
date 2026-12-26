import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Sends asked longer ago than this need a second yes, so an old message never goes out by habit. */
export const OLD_AFTER_MS = 24 * 60 * 60 * 1000;
/** How long the "Sent 12:28" line stays. */
export const DONE_LINE_MS = 10 * 60 * 1000;
/** On one card. More than this he does not read before he taps. */
export const MAX_MESSAGES = 20;

const attachment = z.object({
  kind: z.enum(["image", "file"]),
  name: z.string(),
  size: z.number().nullable(),
  /** The plugin's own copy on the host, which is what goes out. Null for a file allowed ahead of time. */
  path: z.string().nullable(),
});
export type CardAttachment = z.infer<typeof attachment>;

/**
 * - `waiting`: nothing went out; only the owner's tap can send it.
 * - `sending`: tapped, the sender runs.
 * - `sent`, `allowed`: done; the line leaves by itself.
 * - `failed`: something did not go out. Its messages say which.
 * - `unknown`: it may have gone out. Never sent again without the owner saying so.
 * - `missed`: a queued send that was refused or too late at its planned time. The card only says so.
 */
export const cardState = z.enum(["waiting", "sending", "sent", "allowed", "failed", "unknown", "missed"]);
export type CardState = z.infer<typeof cardState>;

/** Of one message. A message that sends as several (a text, then a file) can end in part: `partsSent` of `parts`. */
export const messageState = z.enum(["waiting", "sending", "sent", "failed", "unknown"]);
export type MessageState = z.infer<typeof messageState>;

const cardMessage = z.object({
  /** Its place in the ask. Stays the same when another one is removed. */
  index: z.number(),
  text: z.string(),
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

export const sendCard = z.object({
  id: z.string(),
  /** `allow` covers one later send and sends nothing now. */
  kind: z.enum(["send", "allow"]),
  platform: z.string(),
  chatName: z.string().nullable(),
  chatId: z.string(),
  profile: z.string(),
  agentId: z.string().nullable(),
  /** When a queued send was planned to go out. */
  plannedAt: z.number().nullable(),
  /** In the order they go out, one after another. Without the ones he removed. */
  messages: z.array(cardMessage),
  /** Names exactly this chat, and every text and file content in order. A tap carries it back. */
  digest: z.string(),
  askedAt: z.number(),
  state: cardState,
  stateAt: z.number(),
  error: z.string().nullable(),
  /** An earlier try may have gone out, or on a `missed` card, the send itself. */
  maybeOut: z.boolean(),
  allowedUntil: z.number().nullable(),
});
export type SendCard = z.infer<typeof sendCard>;

/** Every card the owner should see, pushed on each change. `now` is the host's clock. Read-only. */
export const openCards = defineSubscription({
  name: "chatbridge.cards",
  input: z.object({}),
  event: z.object({ now: z.number(), cards: z.array(sendCard) }),
});

/** Strict: an app from before `changes` sends his edit in another field, and dropping it would send the old words. */
export const decideInput = z.strictObject({
  id: z.string(),
  /** `sent-already` settles an unknown outcome; `close` takes a finished card away. */
  action: z.enum(["send", "decline", "sent-already", "close"]),
  /** The digest of the card that was on screen. A different one is refused. */
  seen: z.string(),
  /** What he changed on the card, by message: his own text, or null for one he removed. */
  changes: z.array(z.object({ index: z.number().int().min(0), text: z.string().max(65_000).nullable() })).optional(),
  /** His second yes: `old` for a card over a day old, `again` after an unknown outcome. */
  confirm: z.enum(["old", "again"]).optional(),
});
export type DecideInput = z.infer<typeof decideInput>;

export const refusal = z.enum(["gone", "changed", "files", "confirm-old", "confirm-again", "empty", "not-owner"]);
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
