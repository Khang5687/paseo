import { memo, useCallback, useMemo, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { pillStyles } from "@/components/ui/pill";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useComposerPillBody } from "@/composer/pill-styles";
import { sideTopicsChip } from "./model";
import { useAgentSideTopics, useHostSupportsSideTopics } from "./store";

/** "By the way · 2 topics" above the message box; a dot when an answer is waiting. */
export const SideTopicsChip = memo(function SideTopicsChip({
  serverId,
  agentId,
  onPress,
}: {
  serverId: string;
  agentId: string;
  onPress: () => void;
}): ReactElement | null {
  const supported = useHostSupportsSideTopics(serverId);
  if (!supported) return null;
  return <SupportedChip serverId={serverId} agentId={agentId} onPress={onPress} />;
});

function SupportedChip({
  serverId,
  agentId,
  onPress,
}: {
  serverId: string;
  agentId: string;
  onPress: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  const topics = useAgentSideTopics(serverId, agentId);
  const chip = useMemo(() => sideTopicsChip(topics), [topics]);
  const [isHovered, setIsHovered] = useState(false);
  const handleHoverIn = useCallback(() => setIsHovered(true), []);
  const handleHoverOut = useCallback(() => setIsHovered(false), []);
  const pillBody = useComposerPillBody();
  const bodyStyle = useMemo(
    () => [pillBody, isHovered && pillStyles.bodyActive],
    [isHovered, pillBody],
  );
  if (chip.count === 0) return null;
  const label = t("btw.chip", { count: chip.count });
  return (
    <PressHighlight
      testID="btw-chip"
      accessibilityRole="button"
      accessibilityLabel={chip.hasNew ? t("btw.chipNew", { label }) : label}
      onPress={onPress}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      style={bodyStyle}
      highlightStyle={pillStyles.bodyActive}
    >
      {chip.hasNew ? <View style={styles.dot} testID="btw-chip-dot" /> : null}
      <Text style={[pillStyles.label, isHovered && pillStyles.labelActive]}>{label}</Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.accent },
}));
