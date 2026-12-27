interface ComposerGeometry {
  height: number;
  bottomInset: number;
  /** The keyboard also covers this space below its shift. */
  safeAreaBottom: number;
  keyboardShift: number;
  /** A docked composer rises this much beyond the keyboard shift; see the placement. */
  keyboardGap: number;
  centered: boolean;
  /** The keyboard lies over this much of the dock's bottom, and leaves the room to a pinned card. */
  covered?: number;
}

export interface ComposerCapacity {
  keyboardReserve: number;
  capacity: number;
  /** The room right now, without the reserve a closed keyboard leaves behind. */
  available: number;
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
      Math.max(0, input.keyboardShift - (input.covered ?? 0)) -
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
    capacity: resolveComposerCapacity({ ...input, keyboardShift: keyboardReserve, covered: 0 }),
    available: resolveComposerCapacity(input),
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

/** A pinned card may take this much of the room, so the chat above it stays readable. */
const PINNED_CARD_SHARE = 0.6;

/** `taken` is what else needs the room: the message box with its rows, and a header over the chat. */
export function resolvePinnedCardCapacity(
  available: number | undefined,
  taken = 0,
): number | undefined {
  "worklet";
  if (available === undefined) return undefined;
  // Never 0: the card's height is what tells the slot that there is one.
  return Math.max(1, Math.min(available * PINNED_CARD_SHARE, available - taken));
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
