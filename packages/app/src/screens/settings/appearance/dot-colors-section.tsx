import { useCallback, useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Check from "lucide-react-native/icons/check";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useAppSettings } from "@/hooks/use-settings";
import {
  DEFAULT_DOT_COLORS,
  DOT_COLOR_KINDS,
  DOT_COLOR_NAMES,
  DOT_COLOR_SWATCHES,
  type DotColorKind,
  type DotColorName,
  type Theme,
} from "@/styles/theme";
import { useActiveSkinScheme } from "@/skins/scheme";

const SWATCH_SIZE = 24;
const CHECK_SIZE = 14;

const ThemedCheck = withUnistyles(Check);
const onSwatchMapping = (theme: Theme) => ({ color: theme.colors.palette.white });

function kindLabels(t: TFunction): Record<DotColorKind, { label: string; hint: string }> {
  return {
    asksYou: {
      label: t("settings.appearance.dotColors.asksYou"),
      hint: t("settings.appearance.dotColors.asksYouHint"),
    },
    command: {
      label: t("settings.appearance.dotColors.command"),
      hint: t("settings.appearance.dotColors.commandHint"),
    },
    working: {
      label: t("settings.appearance.dotColors.working"),
      hint: t("settings.appearance.dotColors.workingHint"),
    },
    waiting: {
      label: t("settings.appearance.dotColors.waiting"),
      hint: t("settings.appearance.dotColors.waitingHint"),
    },
    done: {
      label: t("settings.appearance.dotColors.done"),
      hint: t("settings.appearance.dotColors.doneHint"),
    },
    failed: {
      label: t("settings.appearance.dotColors.failed"),
      hint: t("settings.appearance.dotColors.failedHint"),
    },
    newChat: {
      label: t("settings.appearance.dotColors.newChat"),
      hint: t("settings.appearance.dotColors.newChatHint"),
    },
  };
}

function colorLabels(t: TFunction): Record<DotColorName, string> {
  return {
    purple: t("settings.appearance.dotColors.purple"),
    pink: t("settings.appearance.dotColors.pink"),
    red: t("settings.appearance.dotColors.red"),
    orange: t("settings.appearance.dotColors.orange"),
    amber: t("settings.appearance.dotColors.amber"),
    green: t("settings.appearance.dotColors.green"),
    teal: t("settings.appearance.dotColors.teal"),
    blue: t("settings.appearance.dotColors.blue"),
  };
}

/**
 * Settings > Appearance > Dot colours (owner decisions Q604, Q605): one row per kind of status
 * dot; tapping a row opens its eight colours. Saved per device with the other app settings, and
 * painted into the theme by `applyAppearance`, so every dot changes at once.
 */
export function DotColorsSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const [openKind, setOpenKind] = useState<DotColorKind | null>(null);
  const kinds = useMemo(() => kindLabels(t), [t]);
  const colors = useMemo(() => colorLabels(t), [t]);
  const scheme = useActiveSkinScheme();

  const pick = useCallback(
    (kind: DotColorKind, color: DotColorName) => {
      setOpenKind(null);
      void updateSettings((current) => ({ dotColors: { ...current.dotColors, [kind]: color } }));
    },
    [updateSettings],
  );
  const reset = useCallback(() => {
    setOpenKind(null);
    void updateSettings({ dotColors: DEFAULT_DOT_COLORS });
  }, [updateSettings]);

  return (
    <SettingsSection title={t("settings.appearance.dotColors.title")}>
      <SettingsCard testID="dot-colors-card">
        {DOT_COLOR_KINDS.map((kind) => (
          <DotColorRow
            key={kind}
            kind={kind}
            label={kinds[kind].label}
            hint={kinds[kind].hint}
            value={settings.dotColors[kind]}
            colorLabels={colors}
            scheme={scheme}
            open={openKind === kind}
            onToggle={setOpenKind}
            onPick={pick}
          />
        ))}
        <View style={styles.resetRow}>
          <Button variant="outline" size="sm" onPress={reset} testID="dot-colors-reset">
            {t("settings.appearance.dotColors.reset")}
          </Button>
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

function DotColorRow({
  kind,
  label,
  hint,
  value,
  colorLabels: labels,
  scheme,
  open,
  onToggle,
  onPick,
}: {
  kind: DotColorKind;
  label: string;
  hint: string;
  value: DotColorName;
  colorLabels: Record<DotColorName, string>;
  scheme: "light" | "dark";
  open: boolean;
  onToggle: (kind: DotColorKind | null) => void;
  onPick: (kind: DotColorKind, color: DotColorName) => void;
}) {
  const { t } = useTranslation();
  const toggle = useCallback(() => onToggle(open ? null : kind), [kind, onToggle, open]);
  const accessibilityState = useMemo(() => ({ expanded: open }), [open]);
  const leading = useMemo(
    () => <View style={[styles.dot, { backgroundColor: DOT_COLOR_SWATCHES[value][scheme] }]} />,
    [scheme, value],
  );
  return (
    <View testID={`dot-color-row-${kind}`}>
      <SettingsRow label={label} hint={hint} leading={leading}>
        <Button
          variant="ghost"
          size="sm"
          onPress={toggle}
          accessibilityLabel={t("settings.appearance.dotColors.change", { kind: label })}
          accessibilityState={accessibilityState}
          testID={`dot-color-toggle-${kind}`}
        >
          {labels[value]}
        </Button>
      </SettingsRow>
      {open ? (
        <View style={styles.swatches} testID={`dot-color-swatches-${kind}`}>
          {DOT_COLOR_NAMES.map((color) => (
            <Swatch
              key={color}
              kind={kind}
              color={color}
              label={labels[color]}
              hex={DOT_COLOR_SWATCHES[color][scheme]}
              selected={color === value}
              onPick={onPick}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Swatch({
  kind,
  color,
  label,
  hex,
  selected,
  onPick,
}: {
  kind: DotColorKind;
  color: DotColorName;
  label: string;
  hex: string;
  selected: boolean;
  onPick: (kind: DotColorKind, color: DotColorName) => void;
}) {
  const press = useCallback(() => onPick(kind, color), [color, kind, onPick]);
  const accessibilityState = useMemo(() => ({ checked: selected }), [selected]);
  const swatchStyle = useMemo(() => [styles.swatch, { backgroundColor: hex }], [hex]);
  return (
    <PressHighlight
      onPress={press}
      style={styles.swatchCell}
      highlightStyle={styles.swatchPressed}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={accessibilityState}
      testID={`dot-color-swatch-${kind}-${color}`}
    >
      <View style={swatchStyle}>
        {selected ? <ThemedCheck size={CHECK_SIZE} uniProps={onSwatchMapping} /> : null}
      </View>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  dot: {
    width: 10,
    height: 10,
    borderRadius: theme.borderRadius.full,
  },
  swatches: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[3],
  },
  swatchCell: {
    padding: 2,
    borderRadius: theme.borderRadius.full,
  },
  swatchPressed: {
    opacity: theme.opacity[50],
  },
  swatch: {
    width: SWATCH_SIZE,
    height: SWATCH_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  resetRow: {
    flexDirection: "row",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
}));
