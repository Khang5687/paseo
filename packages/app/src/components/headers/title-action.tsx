import type { ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";

/**
 * Makes a header's title block one touch target. A phone's header, and an upright iPad's beside
 * its sidebar, have no room for another 44pt icon button; the title block is that big already, so
 * the action costs the title only its glyph (`TitleActionGlyph`).
 */
export interface TitleAction {
  icon: ReactNode;
  label: string;
  onPress: () => void;
  testID: string;
}

/** The title with the action's glyph after it. */
export function TitleActionLine({
  action,
  children,
}: {
  action: TitleAction | null;
  children: ReactNode;
}) {
  if (!action) return children;
  return (
    <View style={styles.line}>
      <View style={styles.title}>{children}</View>
      <TitleActionGlyph action={action} />
    </View>
  );
}

/** The action's glyph, for a row that ends with it. A long title gives way to it. */
export function TitleActionGlyph({ action }: { action: TitleAction }) {
  return <View style={styles.glyph}>{action.icon}</View>;
}

/**
 * Covers the title block; render it last in there. It lies over the text instead of around it, so
 * a screen reader still reads the title and finds the action after it.
 */
export function TitleActionButton({ action }: { action: TitleAction }) {
  return (
    <PressHighlight
      testID={action.testID}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      onPress={action.onPress}
      style={styles.button}
      highlightStyle={styles.highlighted}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 1,
    minWidth: 0,
  },
  title: {
    flexShrink: 1,
    minWidth: 0,
  },
  glyph: {
    flexShrink: 0,
  },
  button: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: theme.borderRadius.md,
    // Inside the frame: the wide header's title block clips what is drawn around it.
    outlineOffset: -2,
  },
  highlighted: {
    backgroundColor: theme.colors.interactionHighlight,
  },
}));
