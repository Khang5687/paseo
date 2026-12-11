import { AppearanceText as Text } from "@/appearance/text";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { View, type TextStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  formatUsd,
  resolveSpendWarningConfig,
  type SpendWarningConfig,
} from "@getpaseo/protocol/spend/schemas";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { FormTextInput } from "@/components/ui/form-field";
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
        const result = await patchConfig({ spendWarning: patch });
        if (!result) setError(t("workspace.terminal.hostDisconnected"));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [patchConfig, t],
  );
  const handleEnabled = useCallback((enabled: boolean) => save({ enabled }), [save]);

  if (!isConnected || !config) return null;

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
            accessibilityLabel={t("spend.settings.enabled")}
            testID="spend-warning-enabled-switch"
          />
        </SettingsRow>
        <SpendAmountRow value={resolved.amountUsd} disabled={!resolved.enabled} onCommit={save} />
        <SpendWindowRow
          minutes={resolved.windowMinutes}
          disabled={!resolved.enabled}
          onCommit={save}
        />
      </SettingsCard>
    </View>
  );
}

/**
 * The text of an uncontrolled number field: follows the saved value, and `show` puts a value back
 * in the field (the input only re-reads `initialValue` when `resetKey` changes).
 */
function useNumberFieldText(saved: string) {
  const [text, setText] = useState(saved);
  const [resetKey, setResetKey] = useState(0);
  const lastSaved = useRef(saved);
  const show = useCallback((next: string) => {
    setText(next);
    setResetKey((key) => key + 1);
  }, []);
  // Only a changed saved value rewrites the field; a rewrite on mount would race the first keystroke.
  useEffect(() => {
    if (lastSaved.current === saved) return;
    lastSaved.current = saved;
    show(saved);
  }, [saved, show]);
  return { text, setText, resetKey, show };
}

function SpendAmountRow({
  value,
  disabled,
  onCommit,
}: {
  value: number;
  disabled: boolean;
  onCommit: (patch: SpendWarningConfig) => void;
}): ReactElement {
  const { t } = useTranslation();
  const field = useNumberFieldText(String(value));
  const { text, show } = field;
  const commit = useCallback(() => {
    const next = parseSpendAmount(text) ?? value;
    show(String(next));
    if (next !== value) onCommit({ amountUsd: next });
  }, [onCommit, show, text, value]);
  return (
    <SettingsRow label={t("spend.settings.amount")} hint={t("spend.settings.amountHint")}>
      <FormTextInput
        size="sm"
        initialValue={field.text}
        resetKey={field.resetKey}
        onChangeText={field.setText}
        onBlur={commit}
        onSubmitEditing={commit}
        editable={!disabled}
        keyboardType="decimal-pad"
        inputMode="decimal"
        selectTextOnFocus
        style={AMOUNT_INPUT_STYLE}
        accessibilityLabel={t("spend.settings.amount")}
        testID="spend-warning-amount-input"
      />
    </SettingsRow>
  );
}

function SpendWindowRow({
  minutes,
  disabled,
  onCommit,
}: {
  minutes: number;
  disabled: boolean;
  onCommit: (patch: SpendWarningConfig) => void;
}): ReactElement {
  const { t } = useTranslation();
  const [unit, setUnit] = useState<WindowUnit>(minutes % 60 === 0 ? "hours" : "minutes");
  const count = unit === "hours" ? Math.max(1, Math.round(minutes / 60)) : minutes;
  const field = useNumberFieldText(String(count));
  const { text, show } = field;

  const commit = useCallback(() => {
    const next = parseSpendWindow(text) ?? count;
    show(String(next));
    const nextMinutes = unit === "hours" ? next * 60 : next;
    if (nextMinutes !== minutes) onCommit({ windowMinutes: nextMinutes });
  }, [count, minutes, onCommit, show, text, unit]);

  // The unit keeps the length of the window: 60 minutes reads as 1 hour, 90 minutes as 2 hours.
  const handleUnit = useCallback(
    (next: WindowUnit) => {
      setUnit(next);
      if (next === "hours" && minutes % 60 !== 0) {
        onCommit({ windowMinutes: Math.max(1, Math.round(minutes / 60)) * 60 });
      }
    },
    [minutes, onCommit],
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
        <FormTextInput
          size="sm"
          initialValue={field.text}
          resetKey={field.resetKey}
          onChangeText={field.setText}
          onBlur={commit}
          onSubmitEditing={commit}
          editable={!disabled}
          keyboardType="number-pad"
          inputMode="numeric"
          selectTextOnFocus
          style={WINDOW_INPUT_STYLE}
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

// Plain objects, not theme styles: FormTextInput flattens its style to split the box from the text,
// and a themed unistyles entry flattens to nothing on web.
const AMOUNT_INPUT_STYLE: TextStyle = { width: 96, textAlign: "right" };
const WINDOW_INPUT_STYLE: TextStyle = { width: 64, textAlign: "right" };

const styles = StyleSheet.create((theme) => ({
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
