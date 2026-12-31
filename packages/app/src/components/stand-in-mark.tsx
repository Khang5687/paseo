import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import ArrowLeftRight from "lucide-react-native/icons/arrow-left-right";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { ICON_SIZE } from "@/styles/theme";

const ThemedArrowLeftRight = withUnistyles(ArrowLeftRight);

/** The line's own height, for a frame that is sized before it draws. */
export const STAND_IN_LINE_HEIGHT = 32;

/** Beside a model's name: another model than the chosen one is answering. */
export function StandInMark() {
  return (
    <View style={styles.mark} testID="model-stand-in-mark">
      <ThemedArrowLeftRight size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
    </View>
  );
}

/** Names the chosen model that another one is standing in for. */
export function StandInLine({ standingInFor }: { standingInFor: string }) {
  const { t } = useTranslation();
  return (
    <View style={styles.line} testID="model-stand-in-line">
      <StandInMark />
      <Text style={styles.lineText} numberOfLines={1}>
        {t("agentControls.model.standingInFor", { model: standingInFor })}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  mark: {
    width: ICON_SIZE.sm,
    height: ICON_SIZE.sm,
    flexShrink: 0,
  },
  line: {
    height: STAND_IN_LINE_HEIGHT,
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  lineText: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
