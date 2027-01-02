import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { SettingsInfoTip, SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { SettingsTextSheet, useSettingsTextSheet } from "@/settings-edits/text-sheet";

const DEFAULT_RESUME_PROMPT = "Resume working.";

// COMPAT(restartRecovery): added in v0.14.0, remove gate after 2027-04-28.
export function RestartRecoveryRow({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const isSupported = useHostFeature(serverId, "resumeOnStartupSetting");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const editKey = `resume-prompt::${serverId}`;
  const sheet = useSettingsTextSheet(editKey);
  const mutation = useMutation({
    mutationFn: async (next: { resumeOnStartup: boolean }) => {
      const result = await patchConfig(next);
      if (!result) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      return result;
    },
  });

  const handleValueChange = useCallback(
    (next: boolean) => {
      mutation.mutate({ resumeOnStartup: next });
    },
    [mutation],
  );

  const handleSave = useCallback(
    async (prompt: string) => {
      const saved = await patchConfig({ resumePrompt: prompt });
      if (!saved) throw new Error(t("workspace.terminal.hostDisconnected"));
    },
    [patchConfig, t],
  );

  const infoTip = useMemo(
    () => (
      <SettingsInfoTip
        title={t("settings.host.agents.resumeOnStartup.title")}
        info={t("settings.host.agents.resumeOnStartup.info")}
      />
    ),
    [t],
  );

  if (!isSupported || !config) return null;

  const isEnabled = config.resumeOnStartup === true;

  return (
    <>
      <SettingsRow
        label={t("settings.host.agents.resumeOnStartup.title")}
        labelAccessory={infoTip}
        hint={t("settings.host.agents.resumeOnStartup.hint")}
        error={mutation.error?.message}
        testID="host-page-restart-recovery-card"
      >
        <View style={styles.trailing}>
          <Button
            variant="outline"
            onPress={sheet.open}
            disabled={!isConnected || !isEnabled || mutation.isPending}
            accessibilityLabel={t("settings.host.agents.resumeOnStartup.editAccessibilityLabel")}
            testID="host-page-restart-recovery-edit"
          >
            {t("settings.host.agents.resumeOnStartup.edit")}
          </Button>
          <Switch
            value={isEnabled}
            onValueChange={handleValueChange}
            disabled={!isConnected || mutation.isPending}
            accessibilityLabel={t("settings.host.agents.resumeOnStartup.title")}
            testID="host-page-restart-recovery-switch"
          />
        </View>
      </SettingsRow>

      {sheet.isOpen ? (
        <SettingsTextSheet
          editKey={editKey}
          title={t("settings.host.agents.resumeOnStartup.prompt")}
          placeholder={DEFAULT_RESUME_PROMPT}
          savedText={config.resumePrompt ?? DEFAULT_RESUME_PROMPT}
          required
          isOffline={!isConnected}
          onSave={handleSave}
          onClose={sheet.close}
          testID="host-page-restart-recovery"
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
}));
