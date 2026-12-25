/**
 * Where a finger on the handle is among the messages. The drag is relative, so the message does not
 * jump when the finger lands off the handle's centre. Every function here runs on the UI thread.
 */
export interface ScrubAnchor {
  /** The message the drag is measured from, as a fraction. */
  position: number;
  /** The finger's travel when that was taken. */
  y: number;
  /** The finger is far from its edge: small steps, so each message of a long chat can be reached. */
  fine: boolean;
}

export interface ScrubTrack {
  count: number;
  /** How far the handle travels from the first message to the last. */
  travel: number;
}

const FINE_POINTS_PER_MESSAGE = 12;
const FINE_FROM = 72;
// Going back needs a clear move, so a finger resting on the border does not flicker between the two.
const COARSE_FROM = 48;

function clampPosition(position: number, count: number): number {
  "worklet";
  return Math.max(0, Math.min(count - 1, position));
}

function pointsPerMessage(track: ScrubTrack, fine: boolean): number {
  "worklet";
  const coarse = track.travel / Math.max(1, track.count - 1);
  return fine ? Math.max(FINE_POINTS_PER_MESSAGE, coarse) : coarse;
}

export function scrubPosition(anchor: ScrubAnchor, track: ScrubTrack, y: number): number {
  "worklet";
  const moved = (y - anchor.y) / pointsPerMessage(track, anchor.fine);
  return clampPosition(anchor.position + moved, track.count);
}

/** `away` is how far the finger is from where it landed, towards the middle of the screen. */
export function moveScrub(
  anchor: ScrubAnchor,
  track: ScrubTrack,
  finger: { y: number; away: number },
): ScrubAnchor {
  "worklet";
  const fine = anchor.fine ? finger.away > COARSE_FROM : finger.away > FINE_FROM;
  if (fine === anchor.fine) return anchor;
  return { position: scrubPosition(anchor, track, finger.y), y: finger.y, fine };
}

/** The handle's place on its track for a position among the messages. */
export function scrubOffset(position: number, track: ScrubTrack): number {
  "worklet";
  if (track.count < 2) return track.travel;
  return (clampPosition(position, track.count) / (track.count - 1)) * track.travel;
}

/** The position under a point of the track, for lines that are pressed where they are. */
export function positionAtOffset(offset: number, track: ScrubTrack): number {
  "worklet";
  if (track.travel <= 0) return 0;
  return clampPosition((offset / track.travel) * (track.count - 1), track.count);
}

export const SCRUB_HANDLE_SIZE = 44;
const MAX_TRAVEL = 320;
const MIN_TRAVEL = 96;

/**
 * The handle's track: in the lower part of the chat, where a thumb reaches, and above the arrow to
 * the end. Null when the chat is too short for one.
 */
export function placeScrubTrack(input: {
  height: number;
  topInset: number;
  bottomInset: number;
}): { top: number; travel: number } | null {
  const bottom = input.height - input.bottomInset;
  const travel = Math.min(MAX_TRAVEL, bottom - SCRUB_HANDLE_SIZE - input.topInset);
  if (travel < MIN_TRAVEL) return null;
  return { top: bottom - SCRUB_HANDLE_SIZE - travel, travel };
}
