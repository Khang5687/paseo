import { Children, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";

/**
 * The buttons at the foot of a sheet, Cancel first. On a phone they share the width, for the thumb;
 * wider they sit at the end. Buttons whose words do not fit side by side go under each other.
 */
export function SheetActions({ children }: { children: ReactNode }): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const actionStyle = [styles.action, isCompact ? styles.actionCompact : styles.actionWide];
  return (
    <View style={styles.actions}>
      {Children.map(children, (child) => (child ? <View style={actionStyle}>{child}</View> : null))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: {
    width: "100%",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  action: {
    minWidth: 112,
    maxWidth: "100%",
  },
  actionCompact: {
    flexGrow: 1,
  },
  actionWide: {
    flexGrow: 0,
  },
}));
