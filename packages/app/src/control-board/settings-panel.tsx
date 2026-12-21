import { useCallback, useMemo, type ReactElement } from "react";
// oxlint-disable-next-line paseo/no-raw-pressable -- Toggle switches and step keys draw their own press, like the keycaps.
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useAppSettings } from "@/hooks/use-settings";
import type { ControlBoardSettings, ControlBoardVolume } from "@/hooks/use-settings/storage";
import { BOARD } from "./board-colors";
import { boardKeyPress, playBoardSound } from "./feedback";
import { Key } from "./keycap";
import { Engraved, Lamp, Panel } from "./parts";

// Board settings (docs/control-board.md): per device, behind the strip's settings key. The two
// switches are toggle switches with a bat lever, ON up and OFF down, like the mock-up's.

function ToggleSwitch({
  label,
  hint,
  on,
  onChange,
  testID,
}: {
  label: string;
  hint: string;
  on: boolean;
  onChange: (on: boolean) => void;
  testID: string;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onChange(!on), [on, onChange]);
  const state = useMemo(() => ({ checked: on }), [on]);
  return (
    <Pressable
      onPressIn={boardKeyPress}
      onPress={handlePress}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={state}
      style={styles.switchRow}
      testID={testID}
    >
      <View style={styles.switchText}>
        <Text style={styles.switchLabel}>{label}</Text>
        <Text style={styles.switchHint}>{hint}</Text>
      </View>
      <Lamp on={on} tone="green" />
      <View style={styles.toggle}>
        <Text style={[styles.toggleMark, styles.toggleOnMark, on ? styles.toggleMarkLit : null]}>
          {t("board.on")}
        </Text>
        <View style={styles.nut} />
        <View style={[styles.bat, on ? styles.batUp : styles.batDown]}>
          <View style={[styles.batTip, on ? styles.batTipUp : styles.batTipDown]} />
        </View>
        <Text style={[styles.toggleMark, styles.toggleOffMark, on ? null : styles.toggleMarkLit]}>
          {t("board.off")}
        </Text>
      </View>
    </Pressable>
  );
}

function StepKeys<T extends string | number>({
  options,
  value,
  onChange,
  testID,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  testID: string;
}): ReactElement {
  return (
    <View style={styles.steps} accessibilityRole="radiogroup" testID={testID}>
      {options.map((option) => (
        <StepKey
          key={String(option.value)}
          value={option.value}
          label={option.label}
          selected={option.value === value}
          onChange={onChange}
          testID={`${testID}-${option.value}`}
        />
      ))}
    </View>
  );
}

function StepKey<T extends string | number>({
  value,
  label,
  selected,
  onChange,
  testID,
}: {
  value: T;
  label: string;
  selected: boolean;
  onChange: (value: T) => void;
  testID: string;
}): ReactElement {
  const state = useMemo(() => ({ selected }), [selected]);
  const onPress = useCallback(() => onChange(value), [onChange, value]);
  return (
    <Pressable
      onPressIn={boardKeyPress}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={state}
      style={[styles.step, selected ? styles.stepOn : null]}
      testID={testID}
    >
      <Text style={[styles.stepText, selected ? styles.stepTextOn : null]}>{label}</Text>
    </Pressable>
  );
}

export function BoardSettingsPanel({
  phone,
  bottomInset,
  onClose,
}: {
  phone: boolean;
  bottomInset: number;
  onClose: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const board = settings.controlBoard;
  const update = useCallback(
    (patch: Partial<ControlBoardSettings>) =>
      void updateSettings((current) => ({
        controlBoard: { ...current.controlBoard, ...patch },
      })),
    [updateSettings],
  );
  const volumes = useMemo(
    () =>
      (["low", "medium", "high"] as const).map((value) => ({
        value,
        label: t(`board.volume.${value}`),
      })),
    [t],
  );
  const settles = useMemo(
    () => [
      { value: 180_000 as const, label: t("board.settle3min") },
      { value: 20_000 as const, label: t("board.settle20s") },
    ],
    [t],
  );
  const handleVolume = useCallback((volume: ControlBoardVolume) => update({ volume }), [update]);
  const handleSettle = useCallback(
    (settleMs: ControlBoardSettings["settleMs"]) => update({ settleMs }),
    [update],
  );
  const handleSound = useCallback((sound: boolean) => update({ sound }), [update]);
  const handleKeyClick = useCallback((keyClick: boolean) => update({ keyClick }), [update]);
  const handleScene = useCallback((scene: boolean) => update({ scene }), [update]);
  const handleSceneWarm = useCallback((sceneWarm: boolean) => update({ sceneWarm }), [update]);
  const handlePlay = useCallback(() => playBoardSound("chime", { force: true }), []);
  return (
    <View style={styles.overlay} testID="board-settings">
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={t("board.close")}
        testID="board-settings-backdrop"
      />
      <Panel
        style={[
          styles.sheet,
          phone ? styles.sheetPhone : styles.sheetWide,
          phone ? { paddingBottom: 18 + bottomInset } : null,
        ]}
      >
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle}>{t("board.settingsTitle")}</Text>
          <Key label={t("board.close")} small onPress={onClose} testID="board-settings-close" />
        </View>
        <ToggleSwitch
          label={t("board.sound")}
          hint={t("board.soundHint")}
          on={board.sound}
          onChange={handleSound}
          testID="board-settings-sound"
        />
        <ToggleSwitch
          label={t("board.keyClick")}
          hint={t("board.keyClickHint")}
          on={board.keyClick}
          onChange={handleKeyClick}
          testID="board-settings-click"
        />
        <Engraved style={styles.groupLabel}>{t("board.volumeLabel")}</Engraved>
        <View style={styles.volumeRow}>
          <View style={styles.flex}>
            <StepKeys
              options={volumes}
              value={board.volume}
              onChange={handleVolume}
              testID="board-settings-volume"
            />
          </View>
          <Key label={t("board.play")} small onPress={handlePlay} testID="board-settings-play" />
        </View>
        <Engraved style={styles.groupLabel}>{t("board.settleLabel")}</Engraved>
        <StepKeys
          options={settles}
          value={board.settleMs}
          onChange={handleSettle}
          testID="board-settings-settle"
        />
        <ToggleSwitch
          label={t("board.scene")}
          hint={t("board.sceneHint")}
          on={board.scene}
          onChange={handleScene}
          testID="board-settings-scene"
        />
        {board.scene ? (
          <ToggleSwitch
            label={t("board.sceneWarm")}
            hint={t("board.sceneWarmHint")}
            on={board.sceneWarm}
            onChange={handleSceneWarm}
            testID="board-settings-scene-warm"
          />
        ) : null}
      </Panel>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
    minWidth: 0,
  },
  overlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 30,
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  sheet: {
    position: "absolute",
    paddingTop: 16,
    paddingHorizontal: 18,
    paddingBottom: 18,
    gap: 4,
    backgroundColor: "#1d1e23",
  },
  sheetWide: {
    left: 14,
    bottom: 96,
    width: 420,
  },
  sheetPhone: {
    left: 0,
    right: 0,
    bottom: 0,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 4,
  },
  sheetTitle: {
    flex: 1,
    color: BOARD.text,
    fontSize: 20,
    fontWeight: "700",
    paddingLeft: 4,
  },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 88,
  },
  switchText: {
    flex: 1,
    gap: 2,
  },
  switchLabel: {
    color: "#d4d4dc",
    fontSize: 15,
  },
  switchHint: {
    color: BOARD.muted,
    fontSize: 12,
  },
  toggle: {
    width: 56,
    height: 84,
  },
  toggleMark: {
    position: "absolute",
    left: 0,
    right: 0,
    textAlign: "center",
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 1.1,
    color: "#6f707a",
  },
  toggleOnMark: {
    top: 0,
  },
  toggleOffMark: {
    bottom: 0,
  },
  toggleMarkLit: {
    color: "#d8d8e0",
  },
  nut: {
    position: "absolute",
    left: 16,
    top: 30,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "#6b6c73",
    boxShadow: "0 0 0 3px #17171b, 0 0 0 4px #393a41, 0 2px 4px rgba(0,0,0,0.7)",
  },
  bat: {
    position: "absolute",
    left: 22.5,
    width: 11,
    height: 23,
    borderRadius: 3,
    backgroundColor: "#c9cad0",
    boxShadow: "0 3px 4px rgba(0,0,0,0.55)",
  },
  batUp: {
    top: 19,
  },
  batDown: {
    top: 42,
  },
  batTip: {
    position: "absolute",
    left: -3,
    width: 17,
    height: 11,
    borderRadius: 8.5,
    backgroundColor: "#e9e9ee",
    boxShadow: "0 2px 3px rgba(0,0,0,0.6)",
  },
  batTipUp: {
    top: -5,
  },
  batTipDown: {
    bottom: -5,
  },
  groupLabel: {
    marginTop: 12,
    marginBottom: 8,
    marginLeft: 4,
  },
  volumeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  steps: {
    flexDirection: "row",
    gap: 3,
    padding: 3,
    borderRadius: 12,
    backgroundColor: "#0a0a0c",
    boxShadow: "inset 0 2px 5px rgba(0,0,0,0.9), inset 0 0 0 1px #24242a",
  },
  step: {
    flex: 1,
    minHeight: 44,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  stepOn: {
    backgroundColor: "#33343c",
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.15), 0 1px 2px rgba(0,0,0,0.6)",
  },
  stepText: {
    color: "#8f8f99",
    fontSize: 13.5,
    fontWeight: "700",
  },
  stepTextOn: {
    color: "#ffffff",
  },
});
