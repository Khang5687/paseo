import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import MessageCircleQuestion from "lucide-react-native/icons/message-circle-question-mark";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { useToast } from "@/contexts/toast-context";
import { toErrorMessage } from "@/utils/error-messages";
import { sideTopicsChip } from "./model";
import { openSideTopicsOfChat } from "./open";
import { useAgentSideTopics } from "./store";

const ThemedIcon = withUnistyles(MessageCircleQuestion);
const ICON = <ThemedIcon size={16} uniProps={mutedIconColorMapping} />;

/** "By the way" in the chat menu: how many topics the chat has, and a dot for a new answer. */
export function SideTopicsMenuItem({
  serverId,
  agentId,
  testID,
}: {
  serverId: string;
  agentId: string;
  testID: string;
}): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const topics = useAgentSideTopics(serverId, agentId);
  const { count, hasNew } = useMemo(() => sideTopicsChip(topics), [topics]);
  const open = useCallback(() => {
    openSideTopicsOfChat({ serverId, agentId }).catch((error: unknown) =>
      toast.error(toErrorMessage(error)),
    );
  }, [agentId, serverId, toast]);
  const trailing = useMemo(
    () =>
      count > 0 ? (
        <View style={styles.trailing}>
          {hasNew ? <View style={styles.dot} testID={`${testID}-dot`} /> : null}
          <Text style={styles.count}>{count}</Text>
        </View>
      ) : undefined,
    [count, hasNew, testID],
  );
  const label = count > 0 ? t("btw.chip", { count }) : t("btw.tabTitle");
  return (
    <DropdownMenuItem
      testID={testID}
      accessibilityLabel={hasNew ? t("btw.chipNew", { label }) : label}
      leading={ICON}
      trailing={trailing}
      onSelect={open}
    >
      {t("btw.tabTitle")}
    </DropdownMenuItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  trailing: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1.5] },
  count: { fontSize: theme.fontSize.base, color: theme.colors.foregroundMuted },
  dot: {
    width: 6,
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
}));
