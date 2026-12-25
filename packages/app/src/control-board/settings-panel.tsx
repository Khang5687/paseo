import { useCallback, useMemo, type ReactElement } from "react";
// oxlint-disable-next-line paseo/no-raw-pressable -- Toggle switches and step keys draw their own press, like the keycaps.
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useAppSettings } from "@/hooks/use-settings";
import type {
  ControlBoardGraphics,
  ControlBoardSettings,
  ControlBoardVolume,
} from "@/hooks/use-settings/storage";
import { BOARD } from "./board-colors";
import { boardKeyPress, playBoardSound } from "./feedback";
import { Key } from "./keycap";
import { Engraved, Lamp, Panel } from "./parts";
import { gpuProblem } from "./scene/gpu";
import { useSceneStore } from "./scene/scene-store";
import { StreetReadout } from "./scene/street-readout";
import { useStepBack } from "./step-back";
import { boardText } from "./text-size";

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

/** The street's part of the settings: how it looks, or why this device leaves it off. */
function StreetSettings({
  board,
  update,
  onClose,
}: {
  board: ControlBoardSettings;
  update: (patch: Partial<ControlBoardSettings>) => void;
  onClose: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const { graphics } = board;
  const levels = useMemo(
    () =>
      (["auto", "high", "medium", "low", "off"] as const).map((value) => ({
        value,
        label: t(`board.graphicsLevels.${value}`),
      })),
    [t],
  );
  const gaveUp = useSceneStore((state) => state.blocked);
  const blocked = graphics === "off" ? null : (gaveUp ?? gpuProblem(graphics));
  const handleGraphics = useCallback(
    (next: ControlBoardGraphics) => {
      // His pick is a new try, also when he picks the level that gave up.
      useSceneStore.setState({ blocked: null });
      update({ graphics: next });
    },
    [update],
  );
  const handleMoving = useCallback((movingCamera: boolean) => update({ movingCamera }), [update]);
  const handleWarm = useCallback((sceneWarm: boolean) => update({ sceneWarm }), [update]);
  return (
    <>
      <Engraved style={styles.groupLabel}>{t("board.graphicsLabel")}</Engraved>
      <StepKeys
        options={levels}
        value={graphics}
        onChange={handleGraphics}
        testID="board-settings-graphics"
      />
      <Text style={styles.groupHint} testID="board-settings-graphics-hint">
        {blocked ? t(`board.graphicsBlocked.${blocked}`) : t("board.graphicsHint")}
      </Text>
      {graphics === "off" || blocked ? null : (
        <>
          <ToggleSwitch
            label={t("board.movingCamera")}
            hint={t("board.movingCameraHint")}
            on={board.movingCamera}
            onChange={handleMoving}
            testID="board-settings-moving-camera"
          />
          <ToggleSwitch
            label={t("board.sceneWarm")}
            hint={t("board.sceneWarmHint")}
            on={board.sceneWarm}
            onChange={handleWarm}
            testID="board-settings-scene-warm"
          />
          <StreetReadout onRun={onClose} />
        </>
      )}
    </>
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
  useStepBack(true, onClose);
  const dimensions = useWindowDimensions();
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
          { maxHeight: dimensions.height - (phone ? 60 : SHEET_BOTTOM + 40) },
          phone ? { paddingBottom: 18 + bottomInset } : null,
        ]}
      >
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle}>{t("board.settingsTitle")}</Text>
          <Key label={t("board.close")} small onPress={onClose} testID="board-settings-close" />
        </View>
        <ScrollView style={styles.sheetScroll}>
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
          <StreetSettings board={board} update={update} onClose={onClose} />
        </ScrollView>
      </Panel>
    </View>
  );
}

const SHEET_BOTTOM = 96;

const styles = StyleSheet.create((theme) => ({
  sheetScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  groupHint: {
    color: BOARD.muted,
    fontSize: boardText(theme, 12),
    paddingLeft: 4,
    paddingTop: 6,
  },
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
    bottom: SHEET_BOTTOM,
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
    fontSize: boardText(theme, 20),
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
    fontSize: boardText(theme, 15),
  },
  switchHint: {
    color: BOARD.muted,
    fontSize: boardText(theme, 12),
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
    fontSize: boardText(theme, 9),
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
    fontSize: boardText(theme, 13.5),
    fontWeight: "700",
  },
  stepTextOn: {
    color: "#ffffff",
  },
}));
