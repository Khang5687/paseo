import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useDisclosureHold } from "@/agent-stream/disclosure";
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

/**
 * A turn the agent could not finish: why, and a way to send the message again. What the provider
 * added, often a page of code lines, waits behind Show details.
 */
export function TurnFailureRow({
  failure,
  itemId,
  serverId,
  agentId,
  readOnly,
}: TurnFailureRowProps) {
  const { t } = useTranslation();
  const { retry, isSending } = useTurnRetry({ serverId, agentId, failureId: itemId });
  const [isOpen, setIsOpen] = useState(false);
  const hold = useDisclosureHold();
  const toggle = useCallback(() => hold(() => setIsOpen((open) => !open)), [hold]);
  return (
    <View style={styles.container}>
      <Alert
        size="sm"
        variant="error"
        role="status"
        title={t("agentStream.failure.stopped", { reason: failure.reason })}
        testID="turn-failure"
      >
        {(retry && !readOnly) || failure.details ? (
          <View style={styles.body}>
            <View style={styles.actions}>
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
              {failure.details ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={toggle}
                  aria-expanded={isOpen}
                  testID="turn-failure-details"
                >
                  {t(
                    isOpen ? "agentStream.failure.hideDetails" : "agentStream.failure.showDetails",
                  )}
                </Button>
              ) : null}
            </View>
            {isOpen ? (
              <Text style={styles.details} selectable>
                {failure.details}
              </Text>
            ) : null}
          </View>
        ) : null}
      </Alert>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { paddingVertical: theme.spacing[3] },
  body: { flex: 1, minWidth: 0, gap: theme.spacing[2] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  details: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    lineHeight: theme.fontSize.code * 1.5,
  },
}));
