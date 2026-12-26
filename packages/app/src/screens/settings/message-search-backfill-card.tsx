import { useCallback, useMemo } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SettingsInfoTip, SettingsRow } from "@/components/settings";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";

/** Whether the host reads its old chats into the search index in the background. On by default. */
export function MessageSearchBackfillRow({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const isSupported = useHostFeature(serverId, "messageSearch");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const mutation = useMutation({
    mutationFn: async (next: boolean) => {
      const result = await patchConfig({ messageSearchBackfill: next });
      if (!result) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      return result;
    },
  });

  const handleValueChange = useCallback(
    (next: boolean) => {
      mutation.mutate(next);
    },
    [mutation],
  );

  const infoTip = useMemo(
    () => (
      <SettingsInfoTip
        title={t("messageSearch.backfill.title")}
        info={t("messageSearch.backfill.info")}
      />
    ),
    [t],
  );

  if (!isConnected || !isSupported || !config) return null;

  return (
    <SettingsRow
      label={t("messageSearch.backfill.title")}
      labelAccessory={infoTip}
      hint={t("messageSearch.backfill.hint")}
      error={mutation.error?.message}
      errorTestID="host-page-message-search-backfill-error"
      testID="host-page-message-search-backfill-card"
    >
      <Switch
        value={config.messageSearchBackfill !== false}
        onValueChange={handleValueChange}
        disabled={mutation.isPending}
        accessibilityLabel={t("messageSearch.backfill.title")}
        testID="host-page-message-search-backfill-switch"
      />
    </SettingsRow>
  );
}
