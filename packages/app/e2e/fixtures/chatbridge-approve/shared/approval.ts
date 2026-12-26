import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Sends asked longer ago than this need a second yes, so an old message never goes out by habit. */
export const OLD_AFTER_MS = 24 * 60 * 60 * 1000;
/** How long the "Sent 12:28" line stays. */
export const DONE_LINE_MS = 10 * 60 * 1000;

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
 * - `failed`: did not go out, or only `partsSent` of `parts` did.
 * - `unknown`: it may have gone out. Never sent again without the owner saying so.
 * - `missed`: a queued send that was refused or too late at its planned time. The card only says so.
 */
export const cardState = z.enum(["waiting", "sending", "sent", "allowed", "failed", "unknown", "missed"]);
export type CardState = z.infer<typeof cardState>;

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
  text: z.string(),
  attachments: z.array(attachment),
  /** Names exactly this chat, text and these file contents. A tap carries it back. */
  digest: z.string(),
  askedAt: z.number(),
  state: cardState,
  stateAt: z.number(),
  error: z.string().nullable(),
  partsSent: z.number(),
  parts: z.number(),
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

export const decideInput = z.object({
  id: z.string(),
  /** `sent-already` settles an unknown outcome; `close` takes a finished card away. */
  action: z.enum(["send", "decline", "sent-already", "close"]),
  /** The digest of the card that was on screen. A different one is refused. */
  seen: z.string(),
  /** The owner's own text, when he edited it on the card. */
  text: z.string().max(65_000).optional(),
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
  input: z.object({ id: z.string(), index: z.number().int().min(0) }),
  output: z.object({ uri: z.string().nullable() }),
});
