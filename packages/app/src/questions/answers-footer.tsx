import type { ReactElement, ReactNode, Ref } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import type { SendPress } from "@/composer/send-to-chat";
import { ANSWERS_FOOTER_DATASET } from "./card-marks";
import { CopyAnswersButton } from "./copy-answers-button";
import { useAnswersSend } from "./use-answers-send";

/** Under a list of questions: how many he answered, Copy answers, and the one Send. */
export function AnswersFooter({
  summary,
  sendLabel,
  sendsTo,
  children,
  getCopyText,
  answered,
  sending,
  onSend,
  style,
  ids,
  rowRef,
}: {
  summary: string;
  sendLabel: string;
  /** The chats with an answer. */
  sendsTo: readonly { serverId: string; agentId: string }[];
  /** Before Send. */
  children?: ReactNode;
  getCopyText: () => string | null;
  answered: number;
  sending: boolean;
  onSend: (press: SendPress) => void;
  style?: StyleProp<ViewStyle>;
  /** The test IDs' prefix. */
  ids: string;
  rowRef?: Ref<View>;
}): ReactElement {
  const sendButton = useAnswersSend({ chats: sendsTo, label: sendLabel, onSend });
  return (
    <View ref={rowRef} style={[styles.footer, style]} dataSet={ANSWERS_FOOTER_DATASET}>
      <View style={styles.status}>
        <Text style={styles.summary} testID={`${ids}-summary`}>
          {summary}
        </Text>
        <CopyAnswersButton getText={getCopyText} disabled={answered === 0} testID={`${ids}-copy`} />
      </View>
      <View style={styles.actions}>
        {children}
        <Button
          variant="default"
          size="sm"
          disabled={answered === 0}
          loading={sending}
          {...sendButton}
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
  status: {
    flexGrow: 9999,
    flexShrink: 1,
    flexBasis: 160,
    minWidth: 160,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  summary: {
    flex: 1,
    minWidth: 0,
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
