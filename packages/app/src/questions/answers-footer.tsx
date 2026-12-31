import type { ReactElement, ReactNode, Ref } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { bySizing } from "@/components/ui/control-geometry";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useTouchSlop, type TouchSlop } from "@/components/ui/touch-slop";
import type { SendPress } from "@/composer/send-to-chat";
import type { Theme } from "@/styles/theme";
import { ANSWERS_FOOTER_DATASET } from "./card-marks";
import { CopyAnswersButton } from "./copy-answers-button";
import { useAnswersSend } from "./use-answers-send";

/** From 32pt to 44pt: into the footer's room above, and the row gap below. */
const NEXT_OPEN_SLOP: TouchSlop = { top: 8, bottom: 4, left: 4, right: 8 };

const ThemedArrowDown = withUnistyles(ArrowDown);
const linkIconMapping = (theme: Theme) => ({ color: theme.colors.foreground });

/** "5 stay open", which goes to the next of them. */
function NextOpenButton({
  label,
  onPress,
  testID,
}: {
  label: string;
  onPress: () => void;
  testID: string;
}): ReactElement {
  const { t } = useTranslation();
  const slop = useTouchSlop(NEXT_OPEN_SLOP);
  return (
    <PressHighlight
      onPress={onPress}
      hitSlop={slop.hitSlop}
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${t("questions.goToNextOpen")}`}
      style={styles.nextOpen}
      highlightStyle={styles.nextOpenPressed}
      testID={testID}
    >
      {slop.area}
      <Text style={styles.nextOpenText}>{label}</Text>
      <ThemedArrowDown size={14} uniProps={linkIconMapping} />
    </PressHighlight>
  );
}

/** Under a list of questions: how many he answered, Copy answers, and the one Send. */
export function AnswersFooter({
  summary,
  stayOpen,
  onNextOpen,
  sendLabel,
  sendsTo,
  children,
  getCopyText,
  answered,
  canSend = answered > 0,
  sending,
  onSend,
  style,
  ids,
  rowRef,
}: {
  summary: string;
  /** How many stay open, after the summary. */
  stayOpen?: string;
  /** Makes `stayOpen` a button that shows the next open one. */
  onNextOpen?: () => void;
  sendLabel: string;
  /** The chats with an answer. */
  sendsTo: readonly { serverId: string; agentId: string }[];
  /** Before Send. */
  children?: ReactNode;
  getCopyText: () => string | null;
  answered: number;
  /** For a Send that does more than send the answers. */
  canSend?: boolean;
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
        <View style={styles.summary} testID={`${ids}-summary`}>
          <Text style={styles.summaryText}>
            {stayOpen && !onNextOpen ? `${summary} · ${stayOpen}` : summary}
          </Text>
          {stayOpen && onNextOpen ? (
            <>
              <Text style={styles.summaryText}>{" · "}</Text>
              <NextOpenButton label={stayOpen} onPress={onNextOpen} testID={`${ids}-next-open`} />
            </>
          ) : null}
        </View>
        <CopyAnswersButton getText={getCopyText} disabled={answered === 0} testID={`${ids}-copy`} />
      </View>
      <View style={styles.actions}>
        {children}
        <Button
          variant="default"
          size="sm"
          disabled={!canSend}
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
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
  },
  summaryText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  nextOpen: {
    minHeight: bySizing({ touch: 32, pointer: 24 }),
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    borderRadius: theme.borderRadius.md,
  },
  nextOpenPressed: {
    backgroundColor: theme.colors.surfaceHover,
  },
  nextOpenText: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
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
