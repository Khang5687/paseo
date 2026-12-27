import { createContext, useCallback, useMemo, type ReactElement } from "react";
import { Text } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { navigateToAgent } from "@/utils/navigate-to-agent";

/** The chat that has a question open, for one ❓ line. */
export interface ElsewhereQuestionMark {
  serverId: string;
  agentId: string;
  /** Its title when this chat asked. */
  title: string;
}

/**
 * The chat's ❓ lines whose question another chat has open, by the line as written. The stream
 * view provides it; a reply shown anywhere else marks nothing.
 */
export const ElsewhereQuestionsContext = createContext<ReadonlyMap<
  string,
  ElsewhereQuestionMark
> | null>(null);

export function useElsewhereQuestionMarks(
  serverId: string,
  agentId: string,
): ReadonlyMap<string, ElsewhereQuestionMark> | null {
  const entries = useSessionStore(
    (state) => state.sessions[serverId]?.agents.get(agentId)?.elsewhereQuestions,
  );
  // Every agent update brings a new array; only a change of its content re-renders the replies.
  const content = entries?.length ? JSON.stringify(entries) : "";
  return useMemo(() => {
    if (!content) return null;
    const parsed: { line: string; agentId: string; title: string }[] = JSON.parse(content);
    return new Map(
      parsed.map((entry) => [entry.line, { serverId, agentId: entry.agentId, title: entry.title }]),
    );
  }, [content, serverId]);
}

const ThemedArrow = withUnistyles(ArrowUpRight);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * The small gray line above a ❓ question another chat has open, "Asked in Voice manager"
 * (docs/questions.md "One question, one box"). The whole line opens that chat.
 */
export function ElsewhereQuestionLine({ mark }: { mark: ElsewhereQuestionMark }): ReactElement {
  const { t } = useTranslation();
  const liveTitle = useSessionStore(
    (state) => state.sessions[mark.serverId]?.agents.get(mark.agentId)?.title,
  );
  const chat = liveTitle || mark.title;
  const text = chat ? t("questions.askedIn", { chat }) : t("questions.askedInAnotherChat");
  const handlePress = useCallback(() => {
    navigateToAgent({ serverId: mark.serverId, agentId: mark.agentId });
  }, [mark.agentId, mark.serverId]);
  return (
    <PressHighlight
      style={styles.line}
      highlightStyle={styles.linePressed}
      onPress={handlePress}
      accessibilityRole="link"
      accessibilityLabel={text}
      testID="elsewhere-question-line"
    >
      <ThemedArrow size={12} uniProps={mutedIconMapping} />
      <Text style={styles.text} numberOfLines={1}>
        {text}
      </Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    gap: theme.spacing[1],
    minHeight: 28,
    paddingHorizontal: theme.spacing[1],
    marginHorizontal: -theme.spacing[1],
    borderRadius: theme.borderRadius.sm,
  },
  linePressed: {
    backgroundColor: theme.colors.surface2,
  },
  text: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
