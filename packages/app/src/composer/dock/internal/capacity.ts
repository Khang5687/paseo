interface ComposerGeometry {
  height: number;
  bottomInset: number;
  /** The keyboard also covers this space below its shift. */
  safeAreaBottom: number;
  keyboardShift: number;
  /** A docked composer rises this much beyond the keyboard shift; see the placement. */
  keyboardGap: number;
  centered: boolean;
}

export interface ComposerCapacity {
  keyboardReserve: number;
  capacity: number;
  /** The room right now, without the reserve a closed keyboard leaves behind. */
  available: number;
  keyboardOpen: boolean;
}

export function resolveComposerCapacity(input: ComposerGeometry): number {
  "worklet";
  // A centered form only translates by the keyboard overlap, so once the keyboard
  // reaches it the form sits on the keyboard and fits above it, not twice over.
  // A bottom-anchored composer pads the safe area inside its own capacity.
  const available = input.centered
    ? Math.min(
        input.height - input.bottomInset,
        input.height - input.safeAreaBottom - input.keyboardShift,
      )
    : input.height -
      input.bottomInset -
      input.keyboardShift -
      Math.min(input.keyboardGap, input.keyboardShift);
  return Math.max(0, available - 5);
}

export interface ComposerBottomPlacement {
  /** The composer's distance from the window bottom with the keyboard closed. */
  restingPadding: number;
  /** How much further than the keyboard's safe-area overlap the composer rises. */
  keyboardGap: number;
}

/**
 * One bottom distance for the docked composer: the safe-area bottom, never closer to
 * the edge than the content spacing. With the keyboard open it keeps the content
 * spacing above the keyboard.
 */
export function resolveComposerBottomPlacement(input: {
  safeAreaBottom: number;
  contentSpacing: number;
}): ComposerBottomPlacement {
  const restingPadding = Math.max(input.safeAreaBottom, input.contentSpacing);
  return {
    restingPadding,
    keyboardGap: input.safeAreaBottom + input.contentSpacing - restingPadding,
  };
}

/** Space below a centered form that the keyboard fills before the form moves. */
export function resolveCenteredClearance(input: {
  viewportHeight: number;
  safeAreaBottom: number;
  formBottom: number;
}): number {
  return Math.max(0, input.viewportHeight - input.safeAreaBottom - input.formBottom);
}

export function updateComposerCapacity(
  previous: ComposerCapacity | undefined,
  input: ComposerGeometry,
): ComposerCapacity {
  "worklet";
  if (input.height <= 0 && previous) return previous;
  // Closing the keyboard moves the composer; it does not enlarge its editing
  // capacity. A subsequent keyboard opening supplies the next reservation.
  const keyboardReserve =
    input.keyboardShift > 0 ? input.keyboardShift : (previous?.keyboardReserve ?? 0);
  return {
    keyboardReserve,
    capacity: resolveComposerCapacity({ ...input, keyboardShift: keyboardReserve }),
    available: resolveComposerCapacity(input),
    keyboardOpen: input.keyboardShift > 0,
  };
}

/** Compact editing leaves conversation space above the complete composer. */
export function resolveInlineComposerCapacity(
  capacity: number | undefined,
  compact: boolean,
): number | undefined {
  "worklet";
  if (capacity === undefined) return undefined;
  // 80% matches the most a user can drag the message box open (composer/input/state.ts).
  return compact ? capacity * 0.8 : capacity;
}

/** On a wide screen a pinned card may take this much of the room, so the chat above it stays readable. */
const PINNED_CARD_SHARE = 0.6;
/** On a phone it may take all but this: about two lines of the chat, to see what it belongs to. */
export const CHAT_GLIMPSE = 44;

/** Undefined where only the space around the card limits it. */
export function resolvePinnedCardCapacity(
  available: number | undefined,
  compact: boolean,
): number | undefined {
  "worklet";
  return available === undefined || compact ? undefined : available * PINNED_CARD_SHARE;
}

/** On a phone the card gets what the header, a glimpse of the chat and the message box leave. */
export function resolveCompactPinnedCardCapacity(
  sizing: ComposerCapacity | undefined,
  input: {
    /** What stands below the card: the rows on the message box and the box. Undefined until measured. */
    below: number | undefined;
    /** What a header over the chat covers, its fade included. */
    topClearance: number;
    /** The part of `topClearance` that is only fade. */
    topFade: number;
  },
): number | undefined {
  "worklet";
  if (!sizing) return undefined;
  if (input.below === undefined) return sizing.available * PINNED_CARD_SHARE;
  // With the keyboard open there is no room for a glimpse, and the card may reach into the fade.
  const kept = sizing.keyboardOpen
    ? input.topClearance - input.topFade / 2
    : input.topClearance + CHAT_GLIMPSE;
  // Never 0: the card's height tells the slot that there is one, and a card that the slot itself
  // shrank to nothing would make the two sizes take turns.
  return Math.max(1, sizing.available - kept - input.below);
}

/**
 * The slot that holds the pinned cards and the message box. Without a card a closed keyboard keeps
 * its reserve, so the message box does not grow. A card needs that room back: the box has its own
 * cap, so only the card uses it.
 */
export function resolveComposerSlotCapacity(
  sizing: ComposerCapacity | undefined,
  hasPinnedCard: boolean,
): number | undefined {
  "worklet";
  return hasPinnedCard ? sizing?.available : sizing?.capacity;
}
