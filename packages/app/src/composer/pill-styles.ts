import { createContext, useContext, useLayoutEffect } from "react";
import type { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { PILL_HEIGHT, pillStyles } from "@/components/ui/pill";
import { useTouchSlop } from "@/components/ui/touch-slop";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useArtBehindContent } from "@/skins/apply-surfaces";
import { SPACING } from "@/styles/theme";
import type { Bounds } from "./bounds";
import type { PillRowTaps } from "./pill-row-taps";
import {
  COMPOSER_STATUS_LINE_HEIGHT,
  COMPOSER_STATUS_LINE_SLOP,
  useComposerStatusLine,
} from "./status-line";

export const COMPOSER_PILL_CLEARANCE = {
  compact: SPACING[2],
  wide: 10,
} as const;

export function resolveComposerPillClearance(isCompact: boolean): number {
  return isCompact ? COMPOSER_PILL_CLEARANCE.compact : COMPOSER_PILL_CLEARANCE.wide;
}

export function resolveComposerTrackTailClearance(isCompact: boolean): number {
  const composerClearance = resolveComposerPillClearance(isCompact);
  const transcriptClearance = isCompact ? SPACING[6] : 20;
  return transcriptClearance + PILL_HEIGHT + composerClearance;
}

export function resolveComposerTrackControlClearance(isCompact: boolean): number {
  const clearance = resolveComposerPillClearance(isCompact);
  return clearance + PILL_HEIGHT + clearance;
}

// Inside the phone's status line the line is the chrome: a pill is its mark and label, and the
// hover and press fill is its only shape.
const statusLineStyles = StyleSheet.create((theme) => ({
  bodyLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: COMPOSER_STATUS_LINE_HEIGHT,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    // Drawn over `pillStyles.body` where a `Pill` adds it as `style`: drop the pill's border.
    borderWidth: 0,
    backgroundColor: "transparent",
  },
  labelOnPicture: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
}));

export interface ComposerPillRow {
  /** Counts a pill in; returns how to count it out. */
  addPill: () => () => void;
  /** Whether the row holds one pill, which may then use all of it. */
  hasOnePill: boolean;
  /** How wide the row is; null until it is measured. */
  width: number | null;
  /** How wide its pills are together, gaps included; null until they are measured. */
  pillsWidth: number | null;
  /** Scrolls the row back to its first pills, for a pill that says what he has just done. */
  showStart: () => void;
  /** Where a pill stands in the window once the row shows its first pills. */
  placeAtStart: (pill: View) => Bounds | null;
  /** Where he tapped the row last. */
  taps: PillRowTaps;
}

/** The row of pills above the message box; null for a pill that stands anywhere else. */
export const ComposerPillRowContext = createContext<ComposerPillRow | null>(null);

/** Counts the calling pill in the row it stands in. A row with none takes no room on the phone. */
function useCountedComposerPill(): void {
  const addPill = useContext(ComposerPillRowContext)?.addPill;
  useLayoutEffect(() => addPill?.(), [addPill]);
}

/** Whether the calling pill has to leave room for others: on a phone they share one narrow row. */
export function useSharesPillRow(): boolean {
  const isCompact = useIsCompactFormFactor();
  const row = useContext(ComposerPillRowContext);
  return isCompact && row !== null && !row.hasOnePill;
}

/** How the calling pill looks where it draws, which counts it in its row. */
export function useComposerPillLook() {
  useCountedComposerPill();
  return usePillLook(useComposerStatusLine() !== null);
}

/**
 * The bordered pill, or its status-line form, which has no fill of its own. There its words stand
 * on the background picture, and the picture is dimmed for text in the full text colour; muted
 * words would reach only 3 to 1 (docs/skins.md).
 */
export function usePillLook(isInLine: boolean) {
  const hasArtBehind = useArtBehindContent();
  const isOnPicture = isInLine && hasArtBehind;
  return {
    body: isInLine ? statusLineStyles.bodyLine : pillStyles.body,
    label: isOnPicture ? statusLineStyles.labelOnPicture : pillStyles.label,
    isOnPicture,
    touchSlop: useTouchSlop(isInLine ? COMPOSER_STATUS_LINE_SLOP : null),
  };
}
