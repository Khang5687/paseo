import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { WorkspaceOpenWorkChat } from "@getpaseo/protocol/messages";
import { PressHighlight } from "@/components/ui/press-highlight";
import { settingsStyles } from "@/styles/settings";

/** The host starts a new chat to take over. */
export const FRESH_TAKER = "fresh";

/** "Who takes over?" for one main agent: the host's suggestions, best first, then a fresh chat. */
export function TakerPicker({
  agentId,
  handover,
  selected,
  onSelect,
}: {
  agentId: string;
  handover: NonNullable<WorkspaceOpenWorkChat["handover"]>;
  selected: string;
  onSelect: (agentId: string, to: string) => void;
}) {
  const { t } = useTranslation();
  const select = useCallback((to: string) => onSelect(agentId, to), [agentId, onSelect]);
  const label = t("saveBeforeArchive.whoTakesOver");
  return (
    <View style={styles.picker}>
      <Text style={styles.label}>{label}</Text>
      {handover.error ? (
        <Text style={styles.error}>
          {t("saveBeforeArchive.takerCheckFailed", { reason: handover.error })}
        </Text>
      ) : null}
      {handover.onHold ? (
        <Text style={styles.why} testID={`archive-handover-on-hold-${agentId}`}>
          {t("saveBeforeArchive.handoverWakes")}
        </Text>
      ) : null}
      <View
        style={settingsStyles.card}
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        testID={`archive-handover-takers-${agentId}`}
      >
        {handover.suggest.map((taker, index) => (
          <TakerRow
            key={taker.id}
            to={taker.id}
            title={taker.title}
            why={taker.why}
            selected={selected === taker.id}
            withBorder={index > 0}
            onSelect={select}
          />
        ))}
        <TakerRow
          to={FRESH_TAKER}
          title={t("saveBeforeArchive.freshChat")}
          why={t("saveBeforeArchive.freshChatWhy")}
          selected={selected === FRESH_TAKER}
          withBorder={handover.suggest.length > 0}
          onSelect={select}
        />
      </View>
    </View>
  );
}

function TakerRow({
  to,
  title,
  why,
  selected,
  withBorder,
  onSelect,
}: {
  to: string;
  title: string;
  why: string;
  selected: boolean;
  withBorder: boolean;
  onSelect: (to: string) => void;
}) {
  const handlePress = useCallback(() => onSelect(to), [onSelect, to]);
  const accessibilityState = useMemo(() => ({ checked: selected }), [selected]);
  const rowStyle = useMemo(
    () => [styles.row, withBorder ? settingsStyles.rowBorder : null],
    [withBorder],
  );
  return (
    <PressHighlight
      style={rowStyle}
      onPress={handlePress}
      accessibilityRole="radio"
      accessibilityLabel={title}
      accessibilityState={accessibilityState}
      aria-checked={selected}
      testID={`archive-handover-taker-${to}`}
    >
      <View style={selected ? styles.radioSelected : styles.radio}>
        {selected ? <View style={styles.radioDot} /> : null}
      </View>
      <View style={styles.rowText}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {why ? (
          <Text style={styles.why} numberOfLines={2}>
            {why}
          </Text>
        ) : null}
      </View>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  picker: {
    gap: theme.spacing[2],
    paddingTop: theme.spacing[2],
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  error: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  why: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  radio: {
    width: 18,
    height: 18,
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.foregroundMuted,
  },
  radioSelected: {
    width: 18,
    height: 18,
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  radioDot: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
}));
