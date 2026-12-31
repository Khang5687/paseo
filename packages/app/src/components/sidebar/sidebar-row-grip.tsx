import GripVertical from "lucide-react-native/icons/grip-vertical";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DragHandle } from "@/dnd";
import type { Theme } from "@/styles/theme";

const ThemedGripVertical = withUnistyles(GripVertical);
const gripIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * The desktop sidebar row's grip, in the row's left padding. A pointer still drags the whole row;
 * the grip shows that the row moves, and it is the keyboard's way in: Tab to it, Space to pick the
 * row up, arrows to move it, Space to drop. It shows while the row is hovered, while it has focus,
 * and during a drag.
 *
 * Goes inside the row's own `<DragHandle variant="container">`, over the row.
 */
export function SidebarRowGrip({
  rowHovered,
  dragging,
  accessibilityLabel,
  testID,
}: {
  rowHovered: boolean;
  dragging: boolean;
  accessibilityLabel: string;
  testID?: string;
}) {
  const [focused, setFocused] = useState(false);
  const handleFocus = useCallback(() => setFocused(true), []);
  const handleBlur = useCallback(() => setFocused(false), []);
  const visible = rowHovered || focused || dragging;
  return (
    <View
      onFocus={handleFocus}
      onBlur={handleBlur}
      style={visible ? styles.grip : styles.gripHidden}
    >
      <DragHandle accessibilityLabel={accessibilityLabel} style={styles.handle} testID={testID}>
        <ThemedGripVertical size={12} uniProps={gripIconMapping} />
      </DragHandle>
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  // Sits in the row's left padding and overhangs it by a pixel or two, so the row's own leading
  // icon does not move.
  const grip = {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: -theme.spacing[1],
    width: theme.spacing[3],
    zIndex: 1,
  } as const;
  return {
    grip,
    // Hidden, not unmounted: Tab must still reach it, and focus shows it.
    gripHidden: { ...grip, opacity: 0 },
    handle: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
    },
  };
});
