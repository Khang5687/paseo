import { AppearanceText as Text } from "@/appearance/text";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  formatUsd,
  resolveSpendWarningConfig,
  type SpendWarningConfig,
} from "@getpaseo/protocol/spend/schemas";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { SavedTextInput } from "@/components/settings/saved-text-input";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeatureMap } from "@/runtime/host-features";
import { useHosts, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { HostProfile } from "@/types/host-connection";
import { parseSpendAmount, parseSpendWindow } from "./model";

type WindowUnit = "minutes" | "hours";

/**
 * Settings › Notifications › Spend warning (owner decision Q289): on/off, the amount and the
 * window, saved on each host's daemon. Hosts without `features.spend` are left out.
 */
export function SpendWarningSettingsSection(): ReactElement | null {
  const { t } = useTranslation();
  const hosts = useHosts();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const supported = useHostFeatureMap(serverIds, "spend");
  const spendHosts = hosts.filter((host) => supported.get(host.serverId) === true);
  if (spendHosts.length === 0) return null;
  return (
    <SettingsSection title={t("spend.settings.title")} testID="notifications-spend-section">
      {spendHosts.map((host) => (
        <SpendWarningHostCard key={host.serverId} host={host} showHost={spendHosts.length > 1} />
      ))}
    </SettingsSection>
  );
}

function SpendWarningHostCard({
  host,
  showHost,
}: {
  host: HostProfile;
  showHost: boolean;
}): ReactElement | null {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(host.serverId);
  const { config, patchConfig } = useDaemonConfig(host.serverId);
  const [error, setError] = useState<string | null>(null);
  const resolved = resolveSpendWarningConfig(config?.spendWarning);

  const save = useCallback(
    async (patch: SpendWarningConfig) => {
      setError(null);
      try {
        if (await patchConfig({ spendWarning: patch })) return true;
        setError(t("workspace.terminal.hostDisconnected"));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
      return false;
    },
    [patchConfig, t],
  );
  const handleEnabled = useCallback((enabled: boolean) => void save({ enabled }), [save]);

  if (!config) return null;

  return (
    <View style={styles.hostBlock}>
      {showHost ? <Text style={styles.hostLabel}>{host.label}</Text> : null}
      <SettingsCard testID={`spend-warning-card-${host.serverId}`}>
        <SettingsRow
          label={t("spend.settings.enabled")}
          hint={t("spend.settings.enabledHint", {
            amount: formatUsd(resolved.amountUsd),
            window: formatWindow(t, resolved.windowMinutes),
          })}
          error={error ?? undefined}
          testID="spend-warning-enabled-row"
        >
          <Switch
            value={resolved.enabled}
            onValueChange={handleEnabled}
            disabled={!isConnected}
            accessibilityLabel={t("spend.settings.enabled")}
            testID="spend-warning-enabled-switch"
          />
        </SettingsRow>
        <SpendAmountRow
          value={resolved.amountUsd}
          disabled={!isConnected || !resolved.enabled}
          onSave={save}
        />
        <SpendWindowRow
          minutes={resolved.windowMinutes}
          disabled={!isConnected || !resolved.enabled}
          onSave={save}
        />
      </SettingsCard>
    </View>
  );
}

type SaveSpendWarning = (patch: SpendWarningConfig) => Promise<boolean>;

function acceptAmount(typed: string): string | null {
  const amount = parseSpendAmount(typed);
  return amount === null ? null : String(amount);
}

function acceptWindow(typed: string): string | null {
  const count = parseSpendWindow(typed);
  return count === null ? null : String(count);
}

function SpendAmountRow({
  value,
  disabled,
  onSave,
}: {
  value: number;
  disabled: boolean;
  onSave: SaveSpendWarning;
}): ReactElement {
  const { t } = useTranslation();
  const handleSave = useCallback(
    (amount: string) => onSave({ amountUsd: Number(amount) }),
    [onSave],
  );
  return (
    <SettingsRow label={t("spend.settings.amount")} hint={t("spend.settings.amountHint")}>
      <SavedTextInput
        size="sm"
        saved={String(value)}
        accept={acceptAmount}
        onSave={handleSave}
        editable={!disabled}
        keyboardType="decimal-pad"
        inputMode="decimal"
        selectTextOnFocus
        frameStyle={styles.amountFrame}
        inputStyle={styles.numberText}
        accessibilityLabel={t("spend.settings.amount")}
        testID="spend-warning-amount-input"
      />
    </SettingsRow>
  );
}

function SpendWindowRow({
  minutes,
  disabled,
  onSave,
}: {
  minutes: number;
  disabled: boolean;
  onSave: SaveSpendWarning;
}): ReactElement {
  const { t } = useTranslation();
  const [unit, setUnit] = useState<WindowUnit>(minutes % 60 === 0 ? "hours" : "minutes");
  const count = unit === "hours" ? Math.max(1, Math.round(minutes / 60)) : minutes;
  const handleSave = useCallback(
    (next: string) => onSave({ windowMinutes: Number(next) * (unit === "hours" ? 60 : 1) }),
    [onSave, unit],
  );

  // The unit keeps the length of the window: 60 minutes reads as 1 hour, 90 minutes as 2 hours.
  const handleUnit = useCallback(
    (next: WindowUnit) => {
      setUnit(next);
      if (next === "hours" && minutes % 60 !== 0) {
        void onSave({ windowMinutes: Math.max(1, Math.round(minutes / 60)) * 60 });
      }
    },
    [minutes, onSave],
  );
  const options = useMemo<SegmentedControlOption<WindowUnit>[]>(
    () => [
      {
        value: "minutes",
        label: t("spend.settings.minutes"),
        disabled,
        testID: "spend-warning-unit-minutes",
      },
      {
        value: "hours",
        label: t("spend.settings.hours"),
        disabled,
        testID: "spend-warning-unit-hours",
      },
    ],
    [disabled, t],
  );

  return (
    <SettingsRow label={t("spend.settings.window")} hint={t("spend.settings.windowHint")}>
      <View style={styles.windowControls}>
        <SavedTextInput
          size="sm"
          saved={String(count)}
          accept={acceptWindow}
          onSave={handleSave}
          editable={!disabled}
          keyboardType="number-pad"
          inputMode="numeric"
          selectTextOnFocus
          frameStyle={styles.windowFrame}
          inputStyle={styles.numberText}
          accessibilityLabel={t("spend.settings.window")}
          testID="spend-warning-window-input"
        />
        <SegmentedControl options={options} value={unit} onValueChange={handleUnit} size="sm" />
      </View>
    </SettingsRow>
  );
}

/** "1 hour", "3 hours", "45 min" in the app language; the daemon's push uses the protocol's English. */
function formatWindow(t: TFunction, windowMinutes: number): string {
  if (windowMinutes >= 60 && windowMinutes % 60 === 0) {
    return t("spend.settings.windowHours", { count: windowMinutes / 60 });
  }
  return t("spend.settings.windowMinutes", { count: windowMinutes });
}

const styles = StyleSheet.create((theme) => ({
  amountFrame: { width: 96 },
  windowFrame: { width: 64 },
  numberText: { textAlign: "right" },
  hostLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  hostBlock: {
    gap: theme.spacing[1],
  },
  windowControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));
