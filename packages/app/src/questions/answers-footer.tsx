import type { ReactElement } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { CopyAnswersButton } from "./copy-answers-button";

/** Under a list of questions: how many he answered, Copy answers, and the one Send. */
export function AnswersFooter({
  summary,
  sendLabel,
  getCopyText,
  answered,
  sending,
  connected = true,
  onSend,
  style,
  ids,
}: {
  summary: string;
  sendLabel: string;
  getCopyText: () => string | null;
  answered: number;
  sending: boolean;
  /** False while the one host that takes the answers is away. */
  connected?: boolean;
  onSend: () => void;
  style?: StyleProp<ViewStyle>;
  /** The test IDs' prefix. */
  ids: string;
}): ReactElement {
  return (
    <View style={[styles.footer, style]}>
      <Text style={styles.summary} testID={`${ids}-summary`}>
        {summary}
      </Text>
      <View style={styles.actions}>
        <CopyAnswersButton getText={getCopyText} disabled={answered === 0} testID={`${ids}-copy`} />
        <Button
          variant="default"
          size="sm"
          disabled={answered === 0 || !connected}
          loading={sending}
          onPress={onSend}
          testID={`${ids}-send`}
        >
          {sendLabel}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The buttons go under the words when those would get less than their basis beside them, and wrap
  // themselves with big text on a narrow phone (docs/design.md, "Responsiveness").
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[2],
    rowGap: theme.spacing[1],
  },
  summary: {
    flexGrow: 9999,
    flexShrink: 1,
    flexBasis: 120,
    minWidth: 120,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexGrow: 1,
    maxWidth: "100%",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[1],
  },
}));
