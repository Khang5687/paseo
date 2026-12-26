import { useCallback, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useGoesOutText } from "@/hosts/goes-out-text";
import { cancelOutboxMessage } from "./index";
import { selectMessageWait, useOutboxStore } from "./store";

/**
 * Under a message the host does not have yet: that it is still sending, or when it goes out and
 * Cancel while that is possible. Any other message has its own row there.
 */
export function MessageWaitLine({
  serverId,
  messageId,
  isPending,
  children,
}: {
  serverId: string | undefined;
  messageId: string | undefined;
  /** False once the message is with its host. */
  isPending: boolean;
  children: ReactElement;
}): ReactElement {
  const wait = useOutboxStore((state) =>
    selectMessageWait(state, isPending ? messageId : undefined),
  );
  if (!wait || !serverId || !messageId) return children;
  if (wait === "sending") return <SendingLine />;
  return <WaitLine serverId={serverId} messageId={messageId} canCancel={wait === "cancellable"} />;
}

function SendingLine(): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.row} testID="message-sending" role="status">
      <Text style={styles.text}>{t("message.sending")}</Text>
    </View>
  );
}

function WaitLine({
  serverId,
  messageId,
  canCancel,
}: {
  serverId: string;
  messageId: string;
  canCancel: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const text = useGoesOutText(serverId);
  const handleCancel = useCallback(() => cancelOutboxMessage(messageId), [messageId]);
  return (
    <View style={styles.row} testID="message-wait" role="status">
      <Text style={styles.text}>{text}</Text>
      {canCancel ? (
        <Button variant="secondary" size="sm" onPress={handleCancel} testID="message-wait-cancel">
          {t("common.actions.cancel")}
        </Button>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "center",
    minHeight: 24,
    gap: theme.spacing[2],
    marginTop: theme.spacing[2],
  },
  text: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
