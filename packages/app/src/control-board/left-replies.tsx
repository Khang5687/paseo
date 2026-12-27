import { useCallback, useMemo, useState, type ReactElement } from "react";
import * as Clipboard from "expo-clipboard";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "@/stores/session-store";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { Lamp } from "./parts";
import { takeOutBoardReply, useBoardReplies, type BoardReply } from "./reply-store";
import { boardText } from "./text-size";

// Replies typed on READY rows whose chat was archived before SEND (docs/control-board.md, "READY").
// A message to an archived chat would bring it back, so SEND leaves them: he copies the words or
// drops them.

type Sessions = ReturnType<typeof useSessionStore.getState>["sessions"];

/**
 * The workspace is archived, or only the agent he wrote to: /clear and /exit leave the workspace.
 * A host whose lists are not here cannot say so, and keeps its replies in SEND.
 */
function isChatArchived(
  { serverId, workspaceId, agentId }: BoardReply,
  sessions: Sessions,
): boolean {
  const session = sessions[serverId];
  if (!session) return false;
  if (session.hasHydratedWorkspaces) {
    const workspace = session.workspaces.get(workspaceId);
    if (!workspace || workspace.archivingAt !== null) return true;
  }
  if (!session.hasHydratedAgents) return false;
  const agent = session.agents.get(agentId) ?? session.agentDetails.get(agentId);
  return !agent || Boolean(agent.archivedAt);
}

/** The typed replies: the ones the next SEND takes, and the ones whose chat is archived. */
export function useTypedReplies(): { toSend: BoardReply[]; left: BoardReply[] } {
  const replies = useBoardReplies((state) => state.replies);
  // A string, so the board draws anew only when a reply changes sides.
  const leftKeys = useSessionStore(({ sessions }) =>
    Object.values(replies)
      .filter((reply) => isChatArchived(reply, sessions))
      .map(({ key }) => key)
      .join("\n"),
  );
  return useMemo(() => {
    const left = new Set(leftKeys.split("\n"));
    const all = Object.values(replies);
    return {
      toSend: all.filter(({ key }) => !left.has(key)),
      left: all.filter(({ key }) => left.has(key)),
    };
  }, [leftKeys, replies]);
}

export function LeftReplies({ replies }: { replies: readonly BoardReply[] }): ReactElement | null {
  if (replies.length === 0) return null;
  return (
    <View style={styles.list}>
      {replies.map((reply) => (
        <LeftReply key={reply.key} reply={reply} />
      ))}
    </View>
  );
}

function LeftReply({ reply }: { reply: BoardReply }): ReactElement {
  const { t } = useTranslation();
  const { key, text } = reply;
  const [copied, setCopied] = useState(false);
  const handleCopy = useCallback(() => {
    void Clipboard.setStringAsync(text).then(() => setCopied(true));
  }, [text]);
  const handleTakeOut = useCallback(() => takeOutBoardReply(key), [key]);
  const testID = `board-left-reply-${reply.workspaceId}`;
  return (
    <View style={styles.card} testID={testID} accessibilityRole="alert">
      <View style={styles.head}>
        <Lamp on tone="red" small />
        <Text style={styles.title} numberOfLines={2}>
          {reply.title}
        </Text>
      </View>
      <Text style={styles.note}>{t("board.replyChatArchived")}</Text>
      <Text style={styles.words} numberOfLines={3}>
        {text.trim()}
      </Text>
      <View style={styles.keys}>
        <Key
          label={t(copied ? "questions.copiedAnswers" : "board.copyWords")}
          small
          onPress={handleCopy}
          testID={`${testID}-copy`}
        />
        <Key
          label={t("board.takeOut")}
          small
          onPress={handleTakeOut}
          testID={`${testID}-take-out`}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: {
    gap: 8,
  },
  card: {
    gap: 6,
    paddingTop: 12,
    paddingHorizontal: 14,
    paddingBottom: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BOARD.red,
    backgroundColor: BOARD.card,
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: BOARD.cardTitle,
    fontSize: boardText(theme, 15),
    fontWeight: "600",
  },
  note: {
    color: BOARD.red,
    fontSize: boardText(theme, 14),
    lineHeight: boardText(theme, 19),
  },
  words: {
    color: BOARD.cardBody,
    fontSize: boardText(theme, 14.5),
    lineHeight: boardText(theme, 20),
  },
  keys: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    paddingTop: 4,
  },
}));
