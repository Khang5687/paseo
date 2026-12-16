import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import EyeOff from "lucide-react-native/icons/eye-off";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { StatusBadge } from "@/components/ui/status-badge";
import type { Theme } from "@/styles/theme";
import { useIsChatHiddenFromAgents } from "./use-hidden-chat";

const ThemedEyeOff = withUnistyles(EyeOff);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const badgeIconMapping = (theme: Theme) => ({
  size: theme.fontSize.sm,
  color: theme.colors.foregroundMuted,
});

const ROW_MARK_ICON = <ThemedEyeOff size={13} uniProps={mutedColorMapping} />;
const BADGE_ICON = <ThemedEyeOff uniProps={badgeIconMapping} />;

/**
 * The crossed-out eye a hidden chat carries (docs/hidden-chats.md). `icon` is the sidebar row's
 * mark and the phone top bar; `badge` adds the words, for the wide top bar. Nothing when the chat
 * is visible or its host has no `features.hiddenChats`.
 */
export function HiddenFromAgentsMark({
  serverId,
  agentId,
  variant,
  testID,
}: {
  serverId: string | null | undefined;
  agentId: string | null | undefined;
  variant: "icon" | "badge";
  testID?: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const hidden = useIsChatHiddenFromAgents(serverId, agentId);
  if (!hidden) return null;
  if (variant === "badge") {
    return (
      <StatusBadge label={t("hiddenChats.badge")} leading={BADGE_ICON} size="xs" testID={testID} />
    );
  }
  return (
    <View
      style={styles.icon}
      accessible
      accessibilityLabel={t("hiddenChats.badge")}
      testID={testID}
    >
      {ROW_MARK_ICON}
    </View>
  );
}

const styles = StyleSheet.create({
  icon: {
    alignItems: "center",
    justifyContent: "center",
  },
});
