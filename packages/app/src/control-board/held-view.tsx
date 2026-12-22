import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { BOARD } from "./board-colors";
import type { BoardChatTarget } from "./chat-side";
import { Key } from "./keycap";
import { nextChatKey, type WorkingChat } from "./model";
import { HostChip, Lamp, type LampTone } from "./parts";
import { focusBoardChat } from "./place-store";
import type { ReadyChat } from "./ready";
import { useReadyActions } from "./ready-view";
import { ProjectLink } from "./view-parts";

type HeldState = "working" | "finished" | "failed" | "quiet";

const LINE = {
  working: "board.heldWorking",
  finished: "board.heldFinished",
  failed: "board.heldFailed",
  quiet: "board.heldQuiet",
} as const satisfies Record<HeldState, string>;

export type HeldLine = (typeof LINE)[HeldState];

const TONE: Record<HeldState, LampTone> = {
  working: "green",
  finished: "green",
  failed: "red",
  quiet: "green",
};

/** How an open chat that waits on nothing stands. */
export interface HeldChat {
  state: HeldState;
  /** Its READY row, when it finished or failed unread. */
  ready: ReadyChat | null;
}

export function describeHeldChat(
  key: string | undefined,
  readyChats: readonly ReadyChat[],
  working: readonly WorkingChat[],
): HeldChat {
  const ready = readyChats.find((chat) => chat.key === key) ?? null;
  const works = working.some((chat) => chat.key === key);
  return { ready, state: works ? "working" : (ready?.kind ?? "quiet") };
}

/** Where the chat stands, in one line. */
export function heldLine(held: HeldChat): HeldLine {
  return LINE[held.state];
}

/**
 * The question side while the open chat asks nothing (docs/control-board.md): opened from READY, or
 * answered in the chat itself. It says where the chat stands; only Mark read clears it.
 */
export function HeldView({
  target,
  chats,
  held,
  answerFor,
  hostLabel,
  phone,
}: {
  target: BoardChatTarget;
  chats: readonly NeedsYouChat[];
  held: HeldChat;
  answerFor: AnswerFor;
  hostLabel: string;
  phone: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { state, ready } = held;
  const actions = useReadyActions();
  const handleMarkRead = useCallback(() => {
    if (ready) actions.markRead(ready);
  }, [actions, ready]);
  // The folded rail lists no chats, so a chat that is answered but not sent is reached from here too.
  const nextKey = useMemo(
    () => nextChatKey(chats, target.key, answerFor) ?? chats[0]?.key ?? null,
    [answerFor, chats, target.key],
  );
  const handleNext = useCallback(() => {
    if (nextKey) focusBoardChat(nextKey);
  }, [nextKey]);
  const arrow = useMemo(() => <Text style={styles.arrow}>›</Text>, []);
  return (
    <View style={phone ? styles.phone : styles.view} testID={`board-held-${target.workspaceId}`}>
      <View style={styles.crumb}>
        <ProjectLink
          serverId={target.serverId}
          projectId={target.projectId}
          name={target.projectName}
          textStyle={styles.project}
          testID="board-crumb-project"
        />
        <Text style={styles.title}>{target.title}</Text>
        <HostChip label={hostLabel} />
      </View>
      <View style={styles.line}>
        <Lamp on={state !== "quiet"} tone={TONE[state]} small />
        <Text style={styles.lineText}>{t(LINE[state])}</Text>
      </View>
      {state === "failed" && ready?.error ? <Text style={styles.error}>{ready.error}</Text> : null}
      {phone ? null : <View style={styles.space} />}
      <View style={styles.foot}>
        {ready ? (
          <Key
            label={t("board.markRead")}
            onPress={handleMarkRead}
            style={phone ? styles.keyPhone : null}
            testID="board-held-mark-read"
          />
        ) : null}
        {phone ? null : <View style={styles.space} />}
        <Key
          label={t("board.nextChat")}
          lamp={nextKey ? "on" : "off"}
          disabled={!nextKey}
          onPress={handleNext}
          trailing={arrow}
          style={phone ? styles.keyPhone : null}
          testID="board-next-chat"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  view: {
    flex: 1,
    minHeight: 0,
    gap: 14,
  },
  phone: {
    gap: 14,
  },
  crumb: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 9,
    paddingLeft: 6,
  },
  project: {
    color: "#cfcfd7",
    fontSize: 17,
  },
  title: {
    flexShrink: 1,
    color: "#ffffff",
    fontSize: 17,
    fontWeight: "600",
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 6,
  },
  lineText: {
    flex: 1,
    color: "#c9c9d2",
    fontSize: 17,
    lineHeight: 25,
  },
  error: {
    color: BOARD.red,
    fontSize: 15,
    lineHeight: 21,
    paddingLeft: 6,
  },
  space: {
    flex: 1,
  },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 12,
  },
  keyPhone: {
    flexGrow: 1,
  },
  arrow: {
    color: BOARD.keyInk,
    fontSize: 22,
    lineHeight: 22,
    fontWeight: "500",
    marginTop: -3,
  },
});
