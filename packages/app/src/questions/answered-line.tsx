import type { ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Check from "lucide-react-native/icons/check";
import { useTranslation } from "react-i18next";
import type { Theme } from "@/styles/theme";

const ThemedCheck = withUnistyles(Check);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * An agent's ✅ lines as one small gray line, "Q818 · Q819 answered" (owner decision Q291). The
 * agent's note stays in its reply's source. The line is not a control: there is nothing to open.
 */
export function AnsweredQuestionLine({ labels }: { labels: readonly string[] }): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.list} testID="answered-questions">
      <View style={styles.line} testID={`answered-question-${labels.join("-")}`}>
        <ThemedCheck size={12} uniProps={mutedIconMapping} />
        <Text style={styles.text}>
          {t("questions.answered", { labels: labels.join(" · "), count: labels.length })}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: {
    alignItems: "flex-start",
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minHeight: 28,
  },
  text: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
