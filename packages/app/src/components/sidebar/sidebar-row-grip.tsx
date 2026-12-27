import GripVertical from "lucide-react-native/icons/grip-vertical";
import { useCallback, useMemo, useState, type ReactElement, type Ref } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { DraggableListDragHandleProps } from "@/components/draggable-list.types";
import type { Theme } from "@/styles/theme";

const ThemedGripVertical = withUnistyles(GripVertical);
const gripIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

// React Native's style types have no `cursor: "grab"`; react-native-web passes it through.
const GRAB_CURSOR = { cursor: "grab" } as object;

/**
 * The desktop sidebar row's grip, in the row's left padding. A pointer still drags the whole row;
 * the grip shows that the row moves, and it is the keyboard's way in: Tab to it, Space to pick the
 * row up, arrows to move it, Space to drop. It shows while the row is hovered, while it has focus,
 * and during a drag.
 *
 * It is the row's drag activator, so the row's own wrapper must not set `setActivatorNodeRef`
 * while a grip is mounted: dnd-kit starts a keyboard drag only from the activator.
 */
export function SidebarRowGrip({
  dragHandleProps,
  rowHovered,
  dragging,
  accessibilityLabel,
  testID,
}: {
  dragHandleProps: DraggableListDragHandleProps;
  rowHovered: boolean;
  dragging: boolean;
  accessibilityLabel: string;
  testID?: string;
}) {
  const [focused, setFocused] = useState(false);
  const handleFocus = useCallback(() => setFocused(true), []);
  const handleBlur = useCallback(() => setFocused(false), []);
  // The grip is a labelled button; dnd-kit's own role, focus stop and "sortable" description
  // would replace that.
  const {
    role: _role,
    tabIndex: _tabIndex,
    "aria-roledescription": _roleDescription,
    ...attributes
  } = dragHandleProps.attributes ?? {};
  const visible = rowHovered || focused || dragging;
  const style = useMemo(
    () => [styles.grip, GRAB_CURSOR, visible ? null : styles.hidden],
    [visible],
  );
  return (
    <View
      {...attributes}
      {...dragHandleProps.listeners}
      ref={dragHandleProps.setActivatorNodeRef as unknown as Ref<View>}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      focusable
      onFocus={handleFocus}
      onBlur={handleBlur}
      style={style}
      testID={testID}
    >
      <ThemedGripVertical size={12} uniProps={gripIconMapping} />
    </View>
  );
}

interface SidebarRowGripInput {
  dragHandleProps: DraggableListDragHandleProps | undefined;
  /** False on the phone and while the row cannot drag (renaming, selecting). */
  enabled: boolean;
  rowHovered: boolean;
  dragging: boolean;
  accessibilityLabel: string;
  testID: string;
}

/**
 * The row's grip, and the ref the row's wrapper passes as `ref`: the row itself is the drag
 * activator only when it has no grip.
 */
export function sidebarRowGripParts({
  dragHandleProps,
  enabled,
  ...gripProps
}: SidebarRowGripInput): { grip: ReactElement | null; rowActivatorRef: Ref<View> | undefined } {
  if (!dragHandleProps || !enabled) {
    return {
      grip: null,
      rowActivatorRef: dragHandleProps?.setActivatorNodeRef as unknown as Ref<View> | undefined,
    };
  }
  return {
    grip: <SidebarRowGrip dragHandleProps={dragHandleProps} {...gripProps} />,
    rowActivatorRef: undefined,
  };
}

const styles = StyleSheet.create((theme) => ({
  // Sits in the row's left padding and overhangs it by a pixel or two, so the row's own leading
  // icon does not move.
  grip: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: -theme.spacing[1],
    width: theme.spacing[3],
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1,
  },
  // Hidden, not unmounted: Tab must still reach it, and focus shows it.
  hidden: {
    opacity: 0,
  },
}));
