import { useCallback, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import { takePickBack } from "@/questions/answer-store";
import { useSessionStore } from "@/stores/session-store";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { Lamp } from "./parts";
import { AnswerWords } from "./question-card";
import { focusBoardChat, setBoardView, setDock } from "./place-store";
import { listReadyChats } from "./ready";
import { setReplying, takeOutBoardReply, type BoardReply } from "./reply-store";
import { takeOutAnswer, type ReviewAnswer, type ReviewGroup } from "./review";
import { BigViewHead, KeptScrollView } from "./view-parts";
import { boardText } from "./text-size";

// The review behind SEND's count (docs/control-board.md): every answer and reply the next SEND
// sends, grouped by chat. Change goes to the card; Take out takes the answer back out of the send.

/** Quiet in the big area; on the wide board a page has no other keys to be quieter than. */
type LineKeyTone = "quiet" | "plain";

function AnswerLine({
  group,
  entry,
  tone,
}: {
  group: ReviewGroup;
  entry: ReviewAnswer;
  tone: LineKeyTone;
}): ReactElement {
  const { t } = useTranslation();
  const handleChange = useCallback(() => {
    takePickBack({
      serverId: group.serverId,
      agentId: entry.agentId,
      question: entry.question,
    });
    focusBoardChat(group.key);
    setDock({ chatKey: group.key, ask: entry.key, mode: "ask" });
  }, [entry.agentId, entry.key, entry.question, group.key, group.serverId]);
  const handleTakeOut = useCallback(
    () =>
      takeOutAnswer({
        serverId: group.serverId,
        agentId: entry.agentId,
        questionId: entry.question.id,
      }),
    [entry.agentId, entry.question.id, group.serverId],
  );
  const label = entry.question.label ?? "";
  const testId = `board-review-${label || entry.question.id}`;
  return (
    <View style={styles.line} testID={testId}>
      <Lamp on tone="green" small />
      <View style={styles.lineText}>
        <Text style={styles.lineTitle} numberOfLines={2}>
          {label ? <Text style={styles.label}>{`${label}  `}</Text> : null}
          {stripMarkdownToText(entry.question.title)}
        </Text>
        <AnswerWords
          question={entry.question}
          answer={entry.answer}
          lines={3}
          style={styles.answer}
        />
      </View>
      <View style={styles.lineKeys}>
        <Key
          label={t("board.change")}
          small
          tone={tone}
          onPress={handleChange}
          testID={`${testId}-change`}
        />
        <Key
          label={t("board.takeOut")}
          small
          tone={tone}
          onPress={handleTakeOut}
          testID={`${testId}-take-out`}
        />
      </View>
    </View>
  );
}

function ReplyLine({ reply, tone }: { reply: BoardReply; tone: LineKeyTone }): ReactElement {
  const { t } = useTranslation();
  const handleChange = useCallback(() => {
    const row = listReadyChats(useSessionStore.getState().sessions).find(
      ({ serverId, replyAgentId }) => serverId === reply.serverId && replyAgentId === reply.agentId,
    );
    if (row) setReplying(row.key, true);
    setBoardView({ kind: "ready", filter: "all", reply: row ? undefined : reply });
  }, [reply]);
  const handleTakeOut = useCallback(() => takeOutBoardReply(reply.key), [reply.key]);
  const testId = `board-review-reply-${reply.workspaceId}`;
  return (
    <View style={styles.line} testID={testId}>
      <Lamp on tone="green" small />
      <View style={styles.lineText}>
        <Text style={styles.lineTitle}>{t("board.yourReply")}</Text>
        <Text style={styles.answer} numberOfLines={3}>
          {reply.text}
        </Text>
      </View>
      <View style={styles.lineKeys}>
        <Key
          label={t("board.change")}
          small
          tone={tone}
          onPress={handleChange}
          testID={`${testId}-change`}
        />
        <Key
          label={t("board.takeOut")}
          small
          tone={tone}
          onPress={handleTakeOut}
          testID={`${testId}-take-out`}
        />
      </View>
    </View>
  );
}

function GroupBlock({ group, tone }: { group: ReviewGroup; tone: LineKeyTone }): ReactElement {
  return (
    <View style={styles.group} testID={`board-review-chat-${group.workspaceId}`}>
      <Text style={styles.groupTitle} numberOfLines={1}>
        {group.projectName ? `${group.projectName}  ›  ` : ""}
        <Text style={styles.groupChat}>{group.title}</Text>
      </Text>
      {group.answers.map((entry) => (
        <AnswerLine key={entry.key} group={group} entry={entry} tone={tone} />
      ))}
      {group.replies.map((reply) => (
        <ReplyLine key={reply.key} reply={reply} tone={tone} />
      ))}
    </View>
  );
}

export function ReviewView({
  groups,
  phone,
  onClose,
}: {
  groups: readonly ReviewGroup[];
  phone: boolean;
  onClose: (() => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  const count = groups.reduce((sum, group) => sum + group.answers.length + group.replies.length, 0);
  const body =
    groups.length > 0 ? (
      groups.map((group) => (
        <GroupBlock key={group.key} group={group} tone={onClose ? "quiet" : "plain"} />
      ))
    ) : (
      <Text style={styles.none}>{t("board.reviewNone")}</Text>
    );
  return (
    <View style={phone ? styles.viewPhone : styles.view} testID="board-review">
      <BigViewHead title={t("board.review")} count={count} onClose={onClose} />
      {phone ? (
        <View style={styles.groups}>{body}</View>
      ) : (
        <KeptScrollView area="review" style={styles.scroll} contentStyle={styles.groups}>
          {body}
        </KeptScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  view: {
    flex: 1,
    minHeight: 0,
    gap: 12,
  },
  viewPhone: {
    gap: 12,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  groups: {
    gap: 14,
    paddingBottom: 8,
  },
  none: {
    color: BOARD.muted,
    fontSize: boardText(theme, 15),
    paddingHorizontal: 6,
  },
  group: {
    gap: 8,
    paddingTop: 10,
    paddingHorizontal: 12,
    paddingBottom: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BOARD.cardBorder,
    backgroundColor: BOARD.card,
  },
  groupTitle: {
    color: "#cfcfd7",
    fontSize: boardText(theme, 14),
  },
  groupChat: {
    color: "#ffffff",
    fontWeight: "600",
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BOARD.answeredBorder,
    backgroundColor: BOARD.answeredFace,
  },
  lineText: {
    flex: 1,
    minWidth: 180,
    gap: 2,
  },
  lineTitle: {
    color: BOARD.answeredTitle,
    fontSize: boardText(theme, 14.5),
    fontWeight: "600",
  },
  label: {
    color: BOARD.greenText,
    fontWeight: "800",
  },
  answer: {
    color: BOARD.cardBody,
    fontSize: boardText(theme, 14),
  },
  lineKeys: {
    flexDirection: "row",
    gap: 8,
  },
}));
