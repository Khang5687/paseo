import { useCallback } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  previewSkinBlur,
  previewSkinVisibility,
  setSkinBlur,
  setSkinShowBehindContent,
  setSkinShowBehindSidebar,
  setSkinVisibility,
  SKIN_BLUR_MAX,
  useSkinBlur,
  useSkinPreferences,
  useSkinVisibility,
} from "@/skins";

function formatPercent(percent: number): string {
  return `${percent}%`;
}

function previewVisibilityPercent(percent: number): void {
  previewSkinVisibility(percent / 100);
}

function commitVisibilityPercent(percent: number): void {
  setSkinVisibility(percent / 100);
}

export function BackgroundControls() {
  const { t } = useTranslation();
  const preferences = useSkinPreferences();
  const visibilityPercent = Math.round(useSkinVisibility() * 100);
  const blur = Math.round(useSkinBlur());

  const formatBlur = useCallback(
    (radius: number) =>
      radius === 0
        ? t("settings.appearance.background.blur.off")
        : t("settings.appearance.background.blur.value", { radius }),
    [t],
  );

  return (
    <SettingsCard>
      <View>
        <SettingsRow
          label={t("settings.appearance.background.visibility.title")}
          hint={t("settings.appearance.background.visibility.hint")}
        >
          <Text style={styles.sliderValue}>{formatPercent(visibilityPercent)}</Text>
        </SettingsRow>
        <View style={styles.slider}>
          <Slider
            value={visibilityPercent}
            min={0}
            max={100}
            onValueChange={previewVisibilityPercent}
            onSlidingComplete={commitVisibilityPercent}
            formatValue={formatPercent}
            accessibilityLabel={t("settings.appearance.background.visibility.title")}
            testID="settings-background-visibility"
          />
        </View>
      </View>
      <View>
        <SettingsRow label={t("settings.appearance.background.blur.title")}>
          <Text style={styles.sliderValue}>{formatBlur(blur)}</Text>
        </SettingsRow>
        <View style={styles.slider}>
          <Slider
            value={blur}
            min={0}
            max={SKIN_BLUR_MAX}
            onValueChange={previewSkinBlur}
            onSlidingComplete={setSkinBlur}
            formatValue={formatBlur}
            accessibilityLabel={t("settings.appearance.background.blur.title")}
            testID="settings-background-blur"
          />
        </View>
      </View>
      <SettingsRow label={t("settings.appearance.background.showBehindSidebar")}>
        <Switch
          value={preferences.showBehindSidebar}
          onValueChange={setSkinShowBehindSidebar}
          accessibilityLabel={t("settings.appearance.background.showBehindSidebar")}
          testID="settings-background-behind-sidebar"
        />
      </SettingsRow>
      <SettingsRow label={t("settings.appearance.background.showBehindContent")}>
        <Switch
          value={preferences.showBehindContent}
          onValueChange={setSkinShowBehindContent}
          accessibilityLabel={t("settings.appearance.background.showBehindContent")}
          testID="settings-background-behind-content"
        />
      </SettingsRow>
    </SettingsCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The slider sits under its row's label, inside the row's bottom padding.
  slider: {
    marginTop: -theme.spacing[4],
    paddingBottom: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
  },
  sliderValue: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
}));
