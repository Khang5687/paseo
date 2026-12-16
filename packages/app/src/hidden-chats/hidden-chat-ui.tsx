import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/ui/status-badge";
import type { Theme } from "@/styles/theme";
import {
  useHiddenChatToggle,
  useIsChatHiddenFromAgents,
  type HiddenChatTarget,
} from "./use-hidden-chat";

const ThemedEye = withUnistyles(Eye);
const ThemedEyeOff = withUnistyles(EyeOff);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const badgeIconMapping = (theme: Theme) => ({
  size: theme.fontSize.sm,
  color: theme.colors.foregroundMuted,
});

/** Menu icons: the crossed-out eye hides, the open eye shows. */
export const HIDE_FROM_AGENTS_MENU_ICON = <ThemedEyeOff size={14} uniProps={mutedColorMapping} />;
export const SHOW_TO_AGENTS_MENU_ICON = <ThemedEye size={14} uniProps={mutedColorMapping} />;
const HEADER_HIDE_ICON = <ThemedEyeOff size={16} uniProps={mutedColorMapping} />;
const HEADER_SHOW_ICON = <ThemedEye size={16} uniProps={mutedColorMapping} />;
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

/**
 * "Hide from agents" / "Show to agents" in a chat's top bar ⋯ menu, with a separator after it.
 * Nothing when there is no chat or its host has no `features.hiddenChats`.
 */
export function ChatHiddenMenuItems({
  chat,
}: {
  chat: HiddenChatTarget | null;
}): ReactElement | null {
  const { t } = useTranslation();
  const toggle = useHiddenChatToggle(chat);
  if (!toggle) return null;
  return (
    <>
      <DropdownMenuItem
        testID={
          toggle.hidden ? "workspace-header-show-to-agents" : "workspace-header-hide-from-agents"
        }
        leading={toggle.hidden ? HEADER_SHOW_ICON : HEADER_HIDE_ICON}
        onSelect={toggle.toggle}
      >
        {toggle.hidden ? t("hiddenChats.show") : t("hiddenChats.hide")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

const styles = StyleSheet.create({
  icon: {
    alignItems: "center",
    justifyContent: "center",
  },
});
