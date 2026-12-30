import type { AttachmentMetadata } from "@/attachments/types";
import type { ViewportSize } from "@/components/zoomable-viewport/geometry";
import type { MarkedPhoto } from "./store";

/**
 * Which two pictures are a before and an after (docs/photo-edit.md, "Before and after"). Two
 * unrelated pictures laid over each other tell nothing, so only these count: two the agent named,
 * or a shot you marked and a newer picture of the same shape.
 */

/** A picture in an agent's reply: its URL as it shows, null until then, and its Markdown alt text. */
export interface ReplyPicture {
  url: string | null;
  alt: string;
}

export interface PairPicture {
  url: string;
  size: ViewportSize;
}

export interface PicturePair {
  before: PairPicture;
  after: PairPicture;
  /** When you sent the before; null when the agent named both. */
  shotSentAt: number | null;
  /** Same width to height, so a spot on one is the same spot on the other. */
  sameShape: boolean;
}

/** A shot older than this is about something else by now. */
const MAX_SHOT_AGE_MS = 24 * 60 * 60 * 1000;
const SHAPE_TOLERANCE = 0.01;
const NAMED_SIDE = /^\s*(before|after)\s*(?::\s*(.*?)\s*)?$/is;

interface NamedPicture {
  url: string | null;
  side: "before" | "after";
  topic: string;
}

function readName({ url, alt }: ReplyPicture): NamedPicture | null {
  const match = NAMED_SIDE.exec(alt);
  if (!match) return null;
  const side = match[1]!.toLowerCase() === "before" ? "before" : "after";
  return { url, side, topic: (match[2] ?? "").toLowerCase() };
}

export function isNamedBefore(picture: ReplyPicture): boolean {
  return readName(picture)?.side === "before";
}

/**
 * The picture of a reply to open in the editor unasked: the first one that shows and is no before,
 * or a before when there is nothing else. Only host pictures can be marked up.
 */
export function pictureToMarkUp(pictures: readonly ReplyPicture[]): string | null {
  const results = pictures.filter((picture) => !isNamedBefore(picture));
  const shown = (results.length > 0 ? results : pictures).find(
    ({ url }) => url !== null && !/^https?:/i.test(url),
  );
  return shown?.url ?? null;
}

/** Pictures with one name, as pairs in reading order; none when it is not clear which go together. */
function pairUp(group: readonly NamedPicture[]): { before: NamedPicture; after: NamedPicture }[] {
  const inOrder = group.length === 2 && group[0]!.side === "after" ? group.toReversed() : group;
  if (inOrder.length % 2 !== 0) return [];
  if (inOrder.some(({ side }, index) => side !== (index % 2 === 0 ? "before" : "after"))) return [];
  return inOrder.flatMap((before, index) =>
    index % 2 === 0 ? [{ before, after: inOrder[index + 1]! }] : [],
  );
}

/**
 * The pair the agent named that holds the picture at `url`: "Before" and "After", or "Before:
 * cart" and "After: cart" for several. A name may come more than once when each Before has its
 * After right behind it.
 */
export function findNamedPair(
  pictures: readonly ReplyPicture[],
  url: string,
): { before: string; after: string } | null {
  const named = pictures.flatMap((picture) => readName(picture) ?? []);
  for (const { topic } of named.filter((picture) => picture.url === url)) {
    for (const { before, after } of pairUp(named.filter((picture) => picture.topic === topic))) {
      if (!before.url || !after.url || before.url === after.url) continue;
      if (before.url === url || after.url === url) return { before: before.url, after: after.url };
    }
  }
  return null;
}

/** The shots you marked and sent to a chat in the day before `at`, newest first; no sketches. */
export function recentShots(
  photos: Record<string, MarkedPhoto>,
  input: { serverId: string; agentId: string; at: number },
): MarkedPhoto[] {
  return Object.values(photos)
    .filter(({ sent, sketch }) => {
      if (!sent || sketch) return false;
      if (sent.serverId !== input.serverId || sent.agentId !== input.agentId) return false;
      return sent.at <= input.at && input.at - sent.at <= MAX_SHOT_AGE_MS;
    })
    .sort((a, b) => b.sent!.at - a.sent!.at);
}

export function isSameShape(a: ViewportSize, b: ViewportSize): boolean {
  const ratio = (a.width * b.height) / (a.height * b.width);
  return Math.abs(ratio - 1) <= SHAPE_TOLERANCE;
}

/**
 * The pair a tapped picture is part of, or null. The agent's names win over your shots. `measure`
 * gives a picture's size as it shows, turned upright; it and `locate` reject for a picture that is
 * gone, which then pairs with nothing.
 */
export async function findPicturePair(input: {
  url: string;
  pictures: readonly ReplyPicture[];
  /** From `recentShots`. */
  shots: readonly MarkedPhoto[];
  measure: (url: string) => Promise<ViewportSize>;
  locate: (photo: AttachmentMetadata) => Promise<string>;
}): Promise<PicturePair | null> {
  const { url, pictures, shots, measure, locate } = input;
  const open = async (at: string): Promise<PairPicture | null> => {
    try {
      return { url: at, size: await measure(at) };
    } catch {
      return null;
    }
  };

  const named = findNamedPair(pictures, url);
  if (named) {
    const [before, after] = await Promise.all([open(named.before), open(named.after)]);
    if (!before || !after) return null;
    return { before, after, shotSentAt: null, sameShape: isSameShape(before.size, after.size) };
  }

  // A picture the agent calls a before is not the result of anything you marked.
  const isBefore = pictures.some((picture) => picture.url === url && isNamedBefore(picture));
  if (isBefore || shots.length === 0) return null;
  const after = await open(url);
  if (!after) return null;
  for (const { photo, sent } of shots) {
    const shotUrl = await locate(photo).catch(() => null);
    const before = shotUrl === null ? null : await open(shotUrl);
    if (before && isSameShape(before.size, after.size)) {
      return { before, after, shotSentAt: sent?.at ?? null, sameShape: true };
    }
  }
  return null;
}
