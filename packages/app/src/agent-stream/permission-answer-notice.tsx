import { useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useGoesOutText } from "@/hosts/goes-out-text";
import type { PermissionAnswer } from "./permission-answers";

/** Where his answer is while the host does not have it: it waits for the host, or it failed. */
export function PermissionAnswerNotice({
  serverId,
  answer,
  onCancel,
}: {
  serverId: string;
  answer: PermissionAnswer | null;
  onCancel: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  const waitingText = useGoesOutText(serverId);
  const canCancel = answer?.canCancel === true;
  const waiting = useMemo(
    () => (
      <View style={styles.row}>
        <Text style={styles.text}>{waitingText}</Text>
        {canCancel ? (
          <Button
            variant="secondary"
            size="sm"
            onPress={onCancel}
            testID="permission-answer-cancel"
          >
            {t("common.actions.cancel")}
          </Button>
        ) : null}
      </View>
    ),
    [canCancel, onCancel, t, waitingText],
  );
  if (answer?.status === "waiting") {
    return (
      <Alert
        variant="info"
        size="sm"
        description={waiting}
        testID="permission-answer-waiting"
        role="status"
      />
    );
  }
  if (answer?.status !== "failed") return null;
  return (
    <Alert
      variant="error"
      size="sm"
      description={t("message.question.responseFailed")}
      testID="permission-answer-failed"
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  text: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
