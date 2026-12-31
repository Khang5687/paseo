import { useCallback, useMemo, useRef } from "react";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Search from "lucide-react-native/icons/search";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { WorkspaceOpenWorkChat } from "@getpaseo/protocol/messages";
import { PressHighlight } from "@/components/ui/press-highlight";
import { settingsStyles } from "@/styles/settings";
import type { Theme } from "@/styles/theme";
import type { TakerChat } from "./taker-chats";
import { takerPlace, takerTitle } from "./taker-page";

/** The host starts a new chat to take over. */
export const FRESH_TAKER = "fresh";

const ThemedSearch = withUnistyles(Search);
const ThemedChevronRight = withUnistyles(ChevronRight);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * "Who takes over?" for one main agent: the host's suggestions, best first, then a fresh chat, the
 * chat you looked up yourself, and the way to look one up.
 */
export function TakerPicker({
  agentId,
  handover,
  other,
  selected,
  onSelect,
  onFindOther,
  onReturn,
}: {
  agentId: string;
  handover: NonNullable<WorkspaceOpenWorkChat["handover"]>;
  /** The chat you picked that the host did not suggest. */
  other: TakerChat | null;
  selected: string;
  onSelect: (agentId: string, to: string) => void;
  onFindOther: (agentId: string) => void;
  /** Called with the picker's view once it is back from the list of chats. */
  onReturn?: (view: View) => void;
}) {
  const { t } = useTranslation();
  const select = useCallback((to: string) => onSelect(agentId, to), [agentId, onSelect]);
  const findOther = useCallback(() => onFindOther(agentId), [agentId, onFindOther]);
  const viewRef = useRef<View>(null);
  const handleLayout = useCallback(() => {
    if (viewRef.current) onReturn?.(viewRef.current);
  }, [onReturn]);
  // Not at module scope: styles read there are made before the saved theme loads.
  const findRowStyle = useMemo(() => [styles.row, settingsStyles.rowBorder], []);
  const label = t("saveBeforeArchive.whoTakesOver");
  return (
    <View ref={viewRef} onLayout={handleLayout} collapsable={false} style={styles.picker}>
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
        {other ? (
          <TakerRow
            to={other.id}
            title={takerTitle(other, t)}
            why={takerPlace(other, t)}
            selected={selected === other.id}
            withBorder
            onSelect={select}
          />
        ) : null}
        <PressHighlight
          style={findRowStyle}
          highlightStyle={styles.rowPressed}
          onPress={findOther}
          accessibilityRole="button"
          accessibilityLabel={t("saveBeforeArchive.otherChat")}
          testID={`archive-handover-other-${agentId}`}
        >
          <ThemedSearch size={18} uniProps={mutedColor} />
          <View style={styles.rowText}>
            <Text style={styles.title} numberOfLines={1}>
              {t("saveBeforeArchive.otherChat")}
            </Text>
            <Text style={styles.why} numberOfLines={2}>
              {t("saveBeforeArchive.otherChatWhy")}
            </Text>
          </View>
          <ThemedChevronRight size={16} uniProps={mutedColor} />
        </PressHighlight>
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
      highlightStyle={styles.rowPressed}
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
        <Text style={styles.title} numberOfLines={2}>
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
  rowPressed: {
    backgroundColor: theme.colors.surface2,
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
