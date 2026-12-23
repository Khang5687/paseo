import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { TurnFailure } from "@/types/turn-failure";
import { useTurnRetry } from "./use-retry";

interface TurnFailureRowProps {
  failure: TurnFailure;
  itemId: string;
  serverId: string;
  agentId: string;
  /** A chat that takes no messages here offers no retry. */
  readOnly: boolean;
}

/** A turn the agent could not finish: why, and a way to send the message again. */
export function TurnFailureRow({
  failure,
  itemId,
  serverId,
  agentId,
  readOnly,
}: TurnFailureRowProps) {
  const { t } = useTranslation();
  const { retry, isSending } = useTurnRetry({ serverId, agentId, failureId: itemId });
  return (
    <View style={styles.container}>
      <Alert
        size="sm"
        variant="error"
        role="status"
        title={t("agentStream.failure.stopped", { reason: failure.reason })}
        description={failure.details}
        testID="turn-failure"
      >
        {retry && !readOnly ? (
          <Button
            size="sm"
            variant="outline"
            onPress={retry}
            loading={isSending}
            disabled={isSending}
            testID="turn-failure-retry"
          >
            {t("agentStream.failure.retry")}
          </Button>
        ) : null}
      </Alert>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { paddingVertical: theme.spacing[3] },
}));
