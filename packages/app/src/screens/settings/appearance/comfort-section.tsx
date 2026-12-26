import { useCallback, useMemo } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { COMFORT_PARTS, type ComfortPart } from "@/appearance/comfort/settings";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Switch } from "@/components/ui/switch";
import { useAppSettings } from "@/hooks/use-settings";

function partLabels(t: TFunction): Record<ComfortPart, { label: string; hint: string }> {
  return {
    biggerButtons: {
      label: t("settings.appearance.comfort.biggerButtons"),
      hint: t("settings.appearance.comfort.biggerButtonsHint"),
    },
    lineSpace: {
      label: t("settings.appearance.comfort.lineSpace"),
      hint: t("settings.appearance.comfort.lineSpaceHint"),
    },
    softerDark: {
      label: t("settings.appearance.comfort.softerDark"),
      hint: t("settings.appearance.comfort.softerDarkHint"),
    },
    warmTint: {
      label: t("settings.appearance.comfort.warmTint"),
      hint: t("settings.appearance.comfort.warmTintHint"),
    },
    lessMotion: {
      label: t("settings.appearance.comfort.lessMotion"),
      hint: t("settings.appearance.comfort.lessMotionHint"),
    },
  };
}

/**
 * Settings > Appearance > Comfort: one switch for long hours, and once it is on, a switch for each
 * of its parts. Turning Comfort off keeps which parts were off.
 */
export function ComfortSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const { comfort } = settings;
  const parts = useMemo(() => partLabels(t), [t]);

  const setComfort = useCallback(
    (key: "enabled" | ComfortPart, value: boolean) => {
      void updateSettings((current) => ({ comfort: { ...current.comfort, [key]: value } }));
    },
    [updateSettings],
  );
  const setEnabled = useCallback((value: boolean) => setComfort("enabled", value), [setComfort]);

  return (
    <SettingsSection title={t("settings.appearance.comfort.title")}>
      <SettingsCard testID="comfort-card">
        <SettingsRow
          label={t("settings.appearance.comfort.enabled")}
          hint={t("settings.appearance.comfort.enabledHint")}
        >
          <Switch
            value={comfort.enabled}
            onValueChange={setEnabled}
            accessibilityLabel={t("settings.appearance.comfort.title")}
            testID="comfort-switch"
          />
        </SettingsRow>
        {comfort.enabled
          ? COMFORT_PARTS.map((part) => (
              <ComfortPartRow
                key={part}
                part={part}
                label={parts[part].label}
                hint={parts[part].hint}
                value={comfort[part]}
                onChange={setComfort}
              />
            ))
          : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function ComfortPartRow({
  part,
  label,
  hint,
  value,
  onChange,
}: {
  part: ComfortPart;
  label: string;
  hint: string;
  value: boolean;
  onChange: (part: ComfortPart, value: boolean) => void;
}) {
  const change = useCallback((next: boolean) => onChange(part, next), [onChange, part]);
  return (
    <SettingsRow label={label} hint={hint}>
      <Switch
        value={value}
        onValueChange={change}
        accessibilityLabel={label}
        testID={`comfort-switch-${part}`}
      />
    </SettingsRow>
  );
}
