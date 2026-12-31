import { createContext, useMemo, type ReactElement, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Pause from "lucide-react-native/icons/pause";
import { useTranslation } from "react-i18next";
import { isQuestionHeld, type QuestionHoldLine } from "@getpaseo/protocol/question-hold";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { ElsewhereQuestionsContext, type ElsewhereQuestionMark } from "./elsewhere-line";
import { TapReplyTextContext, useTapReplyText } from "./question-tap";
import { QuestionJumpContext } from "./withdrawn-line";

/**
 * The labels the chat's agent has on hold now. The stream view provides it; a reply shown
 * anywhere else tags nothing.
 */
export const HeldQuestionsContext = createContext<ReadonlySet<string> | null>(null);

/** The labels of the agent's held questions, or null when it holds none. */
export function useHeldQuestionLabels(
  serverId: string,
  agentId: string,
): ReadonlySet<string> | null {
  // A string, so a half answer typed into a card does not re-render every reply in the chat.
  const joined = useSessionStore((state) =>
    (state.sessions[serverId]?.agents.get(agentId)?.openQuestions ?? [])
      .flatMap((question) => (question.label && isQuestionHeld(question) ? [question.label] : []))
      .join(" "),
  );
  return useMemo(() => (joined ? new Set(joined.split(" ")) : null), [joined]);
}

/**
 * The chat's question contexts in one element: the withdraw line's jump, the held labels, the
 * lines asked in another chat, and the tap that opens a question's card.
 */
export function ChatQuestionsProvider({
  jumpToQuestion,
  heldLabels,
  elsewhere,
  serverId,
  agentId,
  children,
}: {
  jumpToQuestion: (label: string) => void;
  heldLabels: ReadonlySet<string> | null;
  elsewhere: ReadonlyMap<string, ElsewhereQuestionMark> | null;
  serverId: string;
  agentId: string;
  children: ReactNode;
}): ReactElement {
  const tapReplyText = useTapReplyText(serverId, agentId);
  return (
    <QuestionJumpContext.Provider value={jumpToQuestion}>
      <HeldQuestionsContext.Provider value={heldLabels}>
        <ElsewhereQuestionsContext.Provider value={elsewhere}>
          <TapReplyTextContext.Provider value={tapReplyText}>
            {children}
          </TapReplyTextContext.Provider>
        </ElsewhereQuestionsContext.Provider>
      </HeldQuestionsContext.Provider>
    </QuestionJumpContext.Provider>
  );
}

const ThemedPause = withUnistyles(Pause);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * An agent's ⏸️ lines as small gray lines, "Q742 · Q743 · Q744 on hold: after the demo page"
 * (owner decision Q244). Unlike a withdraw, the reason stays: it says what the questions wait on.
 */
export function HeldQuestionLines({ holds }: { holds: readonly QuestionHoldLine[] }): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.list} testID="held-questions">
      {holds.map((hold) => {
        const labels = hold.labels.join(" · ");
        return (
          <View key={hold.labels.join("-")} style={styles.line} testID="held-question-line">
            <ThemedPause size={12} uniProps={mutedIconMapping} />
            <Text style={styles.text}>
              {hold.reason
                ? t("questions.heldLineReason", { labels, reason: hold.reason })
                : t("questions.heldLine", { labels })}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** The small "on hold" tag above a ❓ question the agent holds now. */
export function HeldQuestionTag({ label }: { label: string }): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.tagRow} testID={`held-question-tag-${label}`}>
      <View style={styles.tag}>
        <ThemedPause size={10} uniProps={mutedIconMapping} />
        <Text style={styles.tagText}>{t("questions.heldTag")}</Text>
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
  tagRow: {
    alignItems: "flex-start",
  },
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
  },
  tagText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
