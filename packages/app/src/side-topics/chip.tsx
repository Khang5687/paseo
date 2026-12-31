import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import MessageCircleQuestion from "lucide-react-native/icons/message-circle-question-mark";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { pillStyles } from "@/components/ui/pill";
import { PressHighlight } from "@/components/ui/press-highlight";
import { usePillRowPress } from "@/composer/pill-row-taps";
import { useComposerPillLook, useSharesPillRow } from "@/composer/pill-styles";
import { sideTopicsChip, type SideTopicsChip as SideTopicsChipState } from "./model";
import { useAgentSideTopics, useHostSupportsSideTopics } from "./store";

const ThemedIcon = withUnistyles(MessageCircleQuestion);

interface SideTopicsChipProps {
  serverId: string;
  agentId: string;
  onPress: () => void;
  /** The pills he may have to act on or wait for. The chip follows them, or leads while an answer is unread. */
  children: ReactNode;
}

/**
 * "By the way · 2 topics" above the message box; a dot when an answer is waiting. One long pill
 * fills a phone's row, so behind the others a new answer would wait out of sight.
 */
export function SideTopicsChip({
  serverId,
  agentId,
  onPress,
  children,
}: SideTopicsChipProps): ReactElement {
  const supported = useHostSupportsSideTopics(serverId);
  const topics = useAgentSideTopics(serverId, agentId);
  const chip = useMemo(() => sideTopicsChip(topics), [topics]);
  const pill = supported && chip.count > 0 ? <ChipPill chip={chip} onPress={onPress} /> : null;
  return (
    <>
      {chip.hasNew ? pill : null}
      {children}
      {chip.hasNew ? null : pill}
    </>
  );
}

function ChipPill({
  chip,
  onPress,
}: {
  chip: SideTopicsChipState;
  onPress: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const [isHovered, setIsHovered] = useState(false);
  const handleHoverIn = useCallback(() => setIsHovered(true), []);
  const handleHoverOut = useCallback(() => setIsHovered(false), []);
  const { body: pillBody, label: pillLabel, touchSlop } = useComposerPillLook();
  const handlePress = usePillRowPress("side-topics", onPress);
  const bodyStyle = useMemo(
    () => [pillBody, isHovered && pillStyles.bodyActive],
    [isHovered, pillBody],
  );
  const label = t("btw.chip", { count: chip.count });
  const shortLabel = `${t("btw.tabTitle")} · ${chip.count}`;
  const sharesRow = useSharesPillRow();
  return (
    <PressHighlight
      testID="btw-chip"
      accessibilityRole="button"
      accessibilityLabel={chip.hasNew ? t("btw.chipNew", { label }) : label}
      onPress={handlePress}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      style={bodyStyle}
      highlightStyle={pillStyles.bodyActive}
      hitSlop={touchSlop.hitSlop}
    >
      {touchSlop.area}
      <ThemedIcon size={14} uniProps={mutedIconColorMapping} />
      <Text style={[pillLabel, isHovered && pillStyles.labelActive]}>
        {sharesRow ? shortLabel : label}
      </Text>
      {chip.hasNew ? <View style={styles.dot} testID="btw-chip-dot" /> : null}
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.accent },
}));
