import { useCallback, useMemo } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SwitchIndicator } from "@/components/ui/switch";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import { useOptionalToast } from "@/contexts/toast-api-context";
import { useHosts } from "@/runtime/host-runtime";
import { fenceHashOfKey } from "./run-key";
import { flipRunTell, tellRun, useRunTell, useRunTellOffer } from "./run-tells";
import type { CodeRunScope } from "./scope";
import type { CodeRunRecord } from "./store";

interface RunTellSwitchProps {
  chat: Pick<CodeRunScope, "serverId" | "agentId">;
  runKey: string;
  /** The host the command runs on, which may not be the chat's. */
  runServerId: string;
  /** The run the box shows; null before Run. */
  record: CodeRunRecord | null;
  /** The block says `tell=agent`. */
  marked: boolean;
}

/** "Tell the agent when it ends": one line of the Run box, before Run and while it runs. */
export function RunTellSwitch({ chat, runKey, runServerId, record, marked }: RunTellSwitchProps) {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const hosts = useHosts();
  const touch = useIsCompactFormFactor() || isNative;
  const offer = useRunTellOffer(chat, runServerId);
  const block = fenceHashOfKey(runKey);
  const { on } = useRunTell({ chat, runKey, block, runId: record?.nonce ?? null, marked });
  const flip = useCallback(() => {
    void flipRunTell({
      chat,
      runKey,
      block,
      tell: !on,
      run: record ? tellRun(record, runServerId, chat) : undefined,
    }).catch((error) => {
      console.error("Unable to change whether the agent is told", error);
      toast?.error(t("codeRun.tell.failed"));
    });
  }, [block, chat, on, record, runKey, runServerId, t, toast]);
  const accessibilityState = useMemo(() => ({ checked: on }), [on]);
  const rowStyle = useMemo(() => [styles.row, touch ? styles.touchRow : null], [touch]);
  if (offer.kind === "none") return null;
  if (offer.kind === "blocked") {
    const label = (serverId: string) =>
      hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
    const reason =
      offer.reason === "outdated"
        ? t("codeRun.tell.outdated", { host: label(runServerId) })
        : t("codeRun.tell.unreachable", {
            chatHost: label(chat.serverId),
            host: label(runServerId),
          });
    return (
      <Text style={styles.blocked} testID="code-run-tell-blocked">
        {reason}
      </Text>
    );
  }
  return (
    <PressHighlight
      onPress={flip}
      // The row keeps its place while the hosts are asked, so Run does not move.
      disabled={offer.kind === "asking"}
      style={rowStyle}
      accessibilityRole="switch"
      accessibilityState={accessibilityState}
      aria-checked={on}
      accessibilityLabel={t("codeRun.tell.label")}
      testID="code-run-tell"
    >
      <Text style={styles.label} numberOfLines={1}>
        {t("codeRun.tell.label")}
      </Text>
      <SwitchIndicator value={on} />
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 32,
    borderRadius: theme.borderRadius.md,
  },
  touchRow: {
    minHeight: 44,
  },
  label: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  blocked: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
