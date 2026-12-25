import { useCallback } from "react";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { SavedTextInput } from "@/components/settings/saved-text-input";
import {
  MAX_TERMINAL_SCROLLBACK_LINES,
  MIN_TERMINAL_SCROLLBACK_LINES,
  parseTerminalScrollbackLines,
  useAppSettings,
} from "@/hooks/use-settings";

const MIN_LINES = MIN_TERMINAL_SCROLLBACK_LINES.toLocaleString("en-US");
const MAX_LINES = MAX_TERMINAL_SCROLLBACK_LINES.toLocaleString("en-US");

function acceptScrollbackLines(typed: string): string | null {
  const lines = parseTerminalScrollbackLines(typed.replace(/[^\d]/g, ""));
  return lines === null ? null : String(lines);
}

export function TerminalSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const handleSave = useCallback(
    (lines: string) => {
      void updateSettings({ terminalScrollbackLines: Number(lines) });
    },
    [updateSettings],
  );

  return (
    <SettingsSection title={t("settings.sections.terminal")}>
      <SettingsCard>
        <SettingsRow
          label={t("settings.general.terminalScrollback.label")}
          hint={t("settingsHelp.terminalScrollback", { min: MIN_LINES, max: MAX_LINES })}
        >
          <SavedTextInput
            saved={String(settings.terminalScrollbackLines)}
            accept={acceptScrollbackLines}
            onSave={handleSave}
            keyboardType="number-pad"
            inputMode="numeric"
            selectTextOnFocus
            frameStyle={styles.scrollbackFrame}
            inputStyle={styles.scrollbackInput}
            accessibilityLabel={t("settings.general.terminalScrollback.accessibilityLabel")}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create({
  scrollbackFrame: {
    width: 112,
  },
  scrollbackInput: {
    textAlign: "right",
  },
});
