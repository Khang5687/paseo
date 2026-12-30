import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { notesIn, type Note } from "./copied/notes";

/** Asked longer ago than this needs a second yes, so an old text never goes out by habit. */
export const OLD_AFTER_MS = 24 * 60 * 60 * 1000;
/** How long the "Posted 14:31" line stays. */
export const DONE_LINE_MS = 10 * 60 * 1000;
export const MAX_TEXT = 65_000;

/** Where an agent posts his approved text. Everywhere else he posts it himself (owner Q674). */
export const agentPosts = (site: string): boolean => site === "xda";

export const fileKind = z.enum(["image", "video", "file"]);

const cardFile = z.object({
  kind: fileKind,
  name: z.string(),
  size: z.number(),
  seconds: z.number().nullable(),
  /** The plugin's own copy on the host. */
  path: z.string(),
});
export type CardFile = z.infer<typeof cardFile>;

/**
 * - `waiting`: nothing goes out without his tap. `error` says why an approved one came back.
 * - `changing`: he asked for another text; the agent writes it. Without a `wish` he wrote notes inside the text.
 * - `planned`: approved, waits for its time.
 * - `ready`: approved, the agent was told to post it.
 * - `posting`: the agent has the text. From here on it may be out.
 * - `copied`: he has the text and the page, and posts it himself.
 * - `failed`: it did not go out. `unclear`: nobody knows.
 * - `posted`: it is out. `onPage` is set when the page shows other words than he approved.
 */
export const cardState = z.enum([
  "waiting",
  "changing",
  "planned",
  "ready",
  "posting",
  "copied",
  "failed",
  "unclear",
  "posted",
]);
export type CardState = z.infer<typeof cardState>;

export const postCard = z.object({
  id: z.string(),
  site: z.string(),
  /** The person he answers. Null for a post of its own. */
  to: z.string().nullable(),
  /** "Throwback32 thread". */
  where: z.string().nullable(),
  page: z.string(),
  title: z.string().nullable(),
  theirWords: z.string().nullable(),
  /** What the live post says now, when this changes one. */
  liveText: z.string().nullable(),
  /** The text he saw before this version. */
  against: z.string().nullable(),
  /** What he asked to be different. */
  wish: z.string().nullable(),
  text: z.string(),
  /** What the agent wrote, when the host holds his words in their place. */
  agentText: z.string().nullable(),
  /** He said that the braces in it go out as they stand. */
  asIs: z.boolean(),
  /** How the agent's last try on his notes ended. After `done` his words with the notes are in `against`. */
  rewritten: z.enum(["done", "no-answer"]).nullable(),
  files: z.array(cardFile),
  version: z.number(),
  agentId: z.string().nullable(),
  /** Not before this time. */
  notBefore: z.number().nullable(),
  /** Names everything on the card. A tap carries it back. */
  digest: z.string(),
  askedAt: z.number(),
  state: cardState,
  stateAt: z.number(),
  error: z.string().nullable(),
  /** An agent had the text already. */
  tried: z.boolean(),
  link: z.string().nullable(),
  onPage: z.string().nullable(),
  /** The words he changes are kept once it is out. */
  learn: z.boolean(),
});
export type PostCard = z.infer<typeof postCard>;

/** His notes to the agent in a post, by the same rule here and on the host. None once he said yes to the braces as they stand. */
export const openNotes = ({ asIs, ...post }: Pick<PostCard, "text" | "agentText" | "asIs">): Note[] => (asIs ? [] : notesIn(post));

/** Every card the owner should see, pushed on each change. `now` is the host's clock. Read-only. */
export const openPosts = defineSubscription({
  name: "post-card.cards",
  input: z.object({}),
  event: z.object({ now: z.number(), cards: z.array(postCard) }),
});

export const decideInput = z.strictObject({
  id: z.string(),
  /**
   * `post`: yes, the agent posts it. `copied`: he took the text to post it himself. `not-yet`: he did not.
   * `posted`: he says it is out. `change`: he wants other words, by a `wish` or by the notes in his text.
   * `take-back`: he does not, after all.
   * `cancel`: takes his yes back. `learn`: turns that switch, which is no answer.
   */
  action: z.enum(["post", "copied", "not-yet", "posted", "change", "take-back", "cancel", "learn", "decline", "close"]),
  /** The digest of the card that was on screen. A different one is refused. */
  seen: z.string(),
  /** His own text, when he edited it. */
  text: z.string().max(MAX_TEXT).optional(),
  wish: z.string().max(4000).optional(),
  learn: z.boolean().optional(),
  /** His second yes: `old` for a card over a day old, `again` when it may be out already, `braces` for a note that is none. */
  confirm: z.enum(["old", "again", "braces"]).optional(),
});
export type DecideInput = z.infer<typeof decideInput>;

export const refusal = z.enum(["gone", "changed", "files", "confirm-old", "confirm-again", "empty", "notes", "no-agent", "not-owner"]);
export type Refusal = z.infer<typeof refusal>;

/** The only way to answer a card. Called by the card's buttons. */
export const decidePost = defineRpc({
  name: "post-card.decide",
  input: decideInput,
  output: z.object({ ok: z.boolean(), reason: refusal.nullable() }),
});

/** A picture on a card, small enough to travel to the phone. Null means: show the file name only. */
export const previewImage = defineRpc({
  name: "post-card.preview",
  input: z.object({ id: z.string(), version: z.number().int(), index: z.number().int().min(0) }),
  output: z.object({ uri: z.string().nullable() }),
});

const NAMES = new Map([
  ["xda", "XDA"],
  ["github", "GitHub"],
  ["x", "X"],
  ["reddit", "Reddit"],
  ["youtube", "YouTube"],
  ["hn", "Hacker News"],
  ["linkedin", "LinkedIn"],
  ["facebook", "Facebook"],
]);
/** Any other site goes by its host. */
export const isKnownSite = (site: string): boolean => NAMES.has(site);
export const siteName = (site: string): string => NAMES.get(site) ?? site;
