import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import X from "lucide-react-native/icons/x";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { Theme } from "@/styles/theme";
import { canInspect } from "./entries";
import { AttachmentLeadView } from "./lead";
import type { AttachmentEntry } from "./types";

const CHIP_LEAD_SIZE = 18;
/** Every representation of the attachments sits in a line this tall. */
export const CHIP_HEIGHT = 28;
/** A long name is cut here, whatever room the row has. */
const CHIP_MAX_WIDTH = 260;
/** A name with an end that must stay whole gets the end's room on top. */
const CHIP_MAX_WIDTH_WITH_END = 340;
/** A name longer than this gives way before the short ones beside it. */
const SHORT_NAME = 8;

/** One attachment on a single line: glyph or thumbnail, name, type and, in a draft, remove. */
export function AttachmentChip({
  entry,
  disabled,
  onOpen,
  hidden = false,
}: {
  entry: AttachmentEntry;
  disabled: boolean;
  onOpen: (entry: AttachmentEntry) => void;
  /** Kept only so the row can be measured: nothing names it, finds it or lets it be pressed. */
  hidden?: boolean;
}) {
  const { onRemove } = entry;
  const handleOpen = useCallback(() => onOpen(entry), [onOpen, entry]);
  const danger = entry.tone === "danger";
  const { titleEnd } = entry;
  const chipStyle = useMemo(() => {
    const base = danger ? styles.dangerChip : styles.chip;
    if (titleEnd === undefined || entry.title.length <= SHORT_NAME) return base;
    return [base, styles.longName, titleEnd ? styles.longNameWithEnd : null];
  }, [danger, entry.title, titleEnd]);
  const titleStyle = danger ? styles.dangerTitle : styles.title;
  return (
    <View style={chipStyle} testID={hidden ? undefined : entry.testID}>
      <PressHighlight
        style={onRemove ? styles.body : styles.bodyReadOnly}
        highlightStyle={styles.pressed}
        disabled={entry.open === null ? !canInspect(entry) : disabled}
        onPress={handleOpen}
        accessibilityRole="button"
        accessibilityLabel={hidden ? undefined : entry.openLabel}
      >
        <AttachmentLeadView lead={entry.lead} size={CHIP_LEAD_SIZE} radius={3} />
        {titleEnd ? (
          <View style={styles.titleWithEnd}>
            <Text style={titleStyle} numberOfLines={1}>
              {entry.title}
            </Text>
            <Text style={danger ? styles.dangerTitleEnd : styles.titleEnd} numberOfLines={1}>
              {titleEnd}
            </Text>
          </View>
        ) : (
          <Text style={titleStyle} numberOfLines={1} ellipsizeMode="middle">
            {entry.title}
          </Text>
        )}
        {/* One line, so a type with spaces ("#1 · TXT") cannot wrap and make the chips measure
            narrower out of sight than they are when shown. */}
        {entry.type ? (
          <Text style={styles.type} numberOfLines={1}>
            {entry.type}
          </Text>
        ) : null}
      </PressHighlight>
      {onRemove ? (
        <PressHighlight
          style={styles.remove}
          highlightStyle={styles.pressed}
          disabled={disabled}
          onPress={onRemove}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={hidden ? undefined : entry.removeLabel}
        >
          <ThemedX size={12} uniProps={mutedIconMapping} />
        </PressHighlight>
      ) : null}
    </View>
  );
}

const ThemedX = withUnistyles(X);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const styles = StyleSheet.create((theme) => {
  const chip = {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: CHIP_MAX_WIDTH,
    height: CHIP_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface1,
  } as const;
  const title = {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  } as const;
  return {
    chip,
    dangerChip: { ...chip, borderColor: theme.colors.statusDanger },
    title,
    dangerTitle: { ...title, color: theme.colors.statusDanger },
    // Flex shrinks by weight, so a long name takes the squeeze. The weight is this large so a short
    // chip's share rounds to nothing: a tenth of a pixel less and the browser writes "C…" for "C7".
    longName: { flexShrink: 100_000 },
    longNameWithEnd: { maxWidth: CHIP_MAX_WIDTH_WITH_END, minWidth: 150 },
    titleWithEnd: { flexShrink: 1, minWidth: 0, flexDirection: "row", alignItems: "center" },
    titleEnd: { ...title, flexShrink: 0 },
    dangerTitleEnd: { ...title, flexShrink: 0, color: theme.colors.statusDanger },
    body: {
      flexShrink: 1,
      minWidth: 0,
      height: "100%",
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1.5],
      paddingLeft: theme.spacing[2],
    },
    bodyReadOnly: {
      flexShrink: 1,
      minWidth: 0,
      height: "100%",
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1.5],
      paddingHorizontal: theme.spacing[2],
    },
    pressed: { backgroundColor: theme.colors.surface2 },
    type: {
      flexShrink: 0,
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    remove: {
      width: 26,
      height: 26,
      marginLeft: -theme.spacing[1],
      borderRadius: theme.borderRadius.base,
      alignItems: "center",
      justifyContent: "center",
    },
  };
});
