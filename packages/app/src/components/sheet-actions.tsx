import { Children, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

/**
 * The buttons at the foot of a sheet, Cancel first. On a phone they share the width, for the thumb;
 * wider they sit at the end. Buttons whose words do not fit side by side go under each other.
 */
export function SheetActions({ children }: { children: ReactNode }): ReactElement {
  return (
    <View style={styles.actions}>
      {Children.map(children, (child) =>
        child ? <View style={styles.action}>{child}</View> : null,
      )}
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
    flexGrow: { xs: 1, md: 0 },
    minWidth: 112,
    maxWidth: "100%",
  },
}));
