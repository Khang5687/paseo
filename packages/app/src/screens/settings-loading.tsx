import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { BackHeader } from "@/components/headers/back-header";
import { returnFromSettings, type SettingsView } from "@/navigation/settings-navigation";
import { PanelLoading } from "@/panels/panel-loading";
import { settingsPageTitleKey } from "./settings-page-title";

/** A settings page on its way: he sees at once where he is and can go back. */
export function SettingsLoading({ view }: { view: SettingsView }) {
  const { t } = useTranslation();
  const handleBack = useCallback(() => returnFromSettings(view), [view]);
  return (
    <View style={styles.page}>
      <BackHeader title={t(settingsPageTitleKey(view))} onBack={handleBack} />
      <PanelLoading testID="settings-screen-loading" />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
});
