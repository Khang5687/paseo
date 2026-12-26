import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  SidebarCalloutViewport,
  useActiveSidebarCallout,
} from "@/contexts/sidebar-callout-context";
import { FORK_UPDATE_CALLOUT_ID } from "./model";

/**
 * The fork Update card at the bottom of the phone's chat list (docs/fork-updates.md). The phone
 * sidebar shows no other card: the rest are about the desktop app.
 */
export function ForkUpdateSidebarSlot() {
  const active = useActiveSidebarCallout();
  if (active?.id !== FORK_UPDATE_CALLOUT_ID) return null;
  return (
    <View style={styles.slot} collapsable={false}>
      <SidebarCalloutViewport />
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  slot: {
    width: "100%",
  },
}));
