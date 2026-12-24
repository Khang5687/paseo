import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import Settings from "lucide-react-native/icons/settings";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { useSessionStore } from "@/stores/session-store";
import { BOARD } from "../board-colors";
import type { BoardGauge } from "../gauges";
import { Key } from "../keycap";
import { findSendFailure, type WorkingChat } from "../model";
import { openFullChat } from "../open";
import { focusBoardChat, openListedChat, setWideTab, useBoardPlace } from "../place-store";
import { findChatAgentId, type ReadyChat } from "../ready";
import { ScriptJobReadout, type BoardScriptJob } from "../script-jobs";
import type { BoardTodo } from "../todos";
import { ChatList, TabLamp, type ListRow } from "./chat-list";
import { LimitsKey } from "./limits";
import { countNeedYou, describeWaiting, listTodoChats, type TodoChat, type WideTab } from "./model";

// The left of the wide board: what needs him, what finished, what works, and SEND.

type ListedChat = Pick<
  ReadyChat,
  "key" | "serverId" | "workspaceId" | "projectId" | "projectName" | "title"
>;

/** Opens a chat that does not wait on him; it stays unread until Mark read. */
export function openWideChat(
  chat: ListedChat,
  agentId: string | null,
  place: { tab: WideTab; ask?: string },
): void {
  const { key, serverId, workspaceId, projectId, projectName, title } = chat;
  const session = useSessionStore.getState().sessions[serverId];
  const shown = agentId ?? findChatAgentId(session, workspaceId);
  if (!shown) {
    openFullChat(chat);
    return;
  }
  openListedChat(
    { key, serverId, workspaceId, agentId: shown, projectId, projectName, title },
    place,
  );
}

function openTodoChat(chat: TodoChat): void {
  const { serverId, workspaceId } = chat;
  const session = useSessionStore.getState().sessions[serverId];
  const projectId = session?.workspaces.get(workspaceId)?.projectId ?? null;
  openWideChat({ ...chat, projectId }, chat.agentId, { tab: "need", ask: chat.todos[0].row.key });
}

export interface BoardLists {
  waiting: readonly NeedsYouChat[];
  ready: readonly ReadyChat[];
  working: readonly WorkingChat[];
  todos: readonly BoardTodo[];
}

const NO_ROWS: readonly ListRow[] = [];

function useListRows(
  { waiting, ready, working, todos }: BoardLists,
  tab: WideTab,
  answerFor: AnswerFor,
  hostLabels: ReadonlyMap<string, string>,
): { rows: readonly ListRow[]; todoRows: readonly ListRow[]; olderRows: readonly ListRow[] } {
  const { t } = useTranslation();
  const sendFailures = useBoardPlace((state) => state.sendFailures);
  return useMemo(() => {
    const placeOf = (chat: { serverId: string; projectName: string | null }) =>
      [chat.projectName, hostLabels.get(chat.serverId) ?? chat.serverId]
        .filter(Boolean)
        .join(" · ");
    const base = (chat: ListedChat | TodoChat) => ({
      key: chat.key,
      workspaceId: chat.workspaceId,
      title: chat.title,
      place: placeOf(chat),
    });
    if (tab === "finished") {
      const rows = ready.map(
        (chat): ListRow => ({
          ...base(chat),
          since: chat.since,
          finished: chat.kind === "finished" ? chat : undefined,
          line:
            chat.kind === "failed"
              ? { text: chat.error ?? t("board.failedNoReason"), tone: "failed" }
              : { text: t("board.finished"), tone: "done" },
          onPress: () => openWideChat(chat, chat.replyAgentId, { tab }),
        }),
      );
      return { rows, todoRows: NO_ROWS, olderRows: NO_ROWS };
    }
    if (tab === "working") {
      const rows = working.map(
        (chat): ListRow => ({
          ...base(chat),
          since: chat.runningSince,
          line: { text: t("board.working"), tone: "working" },
          onPress: () => openWideChat(chat, null, { tab }),
        }),
      );
      return { rows, todoRows: NO_ROWS, olderRows: NO_ROWS };
    }
    const rows = waiting.map(
      (chat): ListRow => ({
        ...base(chat),
        since: chat.waitingSince,
        line: describeWaiting(chat, {
          answerFor,
          todos,
          notSent: findSendFailure(sendFailures, chat) !== null,
          t,
        }),
        onPress: () => focusBoardChat(chat.key),
      }),
    );
    const todoRow = (chat: TodoChat): ListRow => ({
      ...base(chat),
      since: null,
      line: { text: chat.todos[0].row.todo.text, tone: "todo" },
      onPress: () => openTodoChat(chat),
    });
    const { current, old } = listTodoChats(todos, waiting);
    return { rows, todoRows: current.map(todoRow), olderRows: old.map(todoRow) };
  }, [answerFor, hostLabels, ready, sendFailures, t, tab, todos, waiting, working]);
}

const EMPTY = {
  need: "board.idle",
  finished: "board.readyNone",
  working: "board.nothingRunning",
} as const satisfies Record<WideTab, string>;

const BACK_ICON = <ChevronLeft size={24} color={BOARD.keyInk} />;
const SETTINGS_ICON = <Settings size={20} color={BOARD.keyInk} />;

export function ListPanel({
  lists,
  answerFor,
  hostLabels,
  selectedKey,
  flashing,
  gauges,
  jobs,
  limitsOpen,
  onLimits,
  street,
  toSend,
  sending,
  onBack,
  onSettings,
  onNewChat,
  onReview,
  onScript,
  onSend,
}: {
  lists: BoardLists;
  answerFor: AnswerFor;
  hostLabels: ReadonlyMap<string, string>;
  /** The chat on the right. */
  selectedKey: string | null;
  flashing: boolean;
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
  limitsOpen: boolean;
  onLimits: () => void;
  /** Its key; null while this device shows no street. */
  street: { big: boolean; onPress: () => void } | null;
  toSend: { answers: number; chats: number };
  sending: boolean;
  onBack: () => void;
  onSettings: () => void;
  onNewChat: () => void;
  onReview: () => void;
  onScript: (key: string) => void;
  onSend: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const tab = useBoardPlace((state) => state.tab);
  const { rows, todoRows, olderRows } = useListRows(lists, tab, answerFor, hostLabels);
  const needYou = useMemo(() => countNeedYou(lists.waiting, answerFor), [answerFor, lists.waiting]);
  const lit = toSend.answers > 0;
  return (
    <View style={styles.panel} testID="board-list">
      <View style={styles.head}>
        <Key label={t("board.back")} icon={BACK_ICON} small onPress={onBack} testID="board-back" />
        {gauges.length > 0 ? (
          <LimitsKey gauges={gauges} open={limitsOpen} onPress={onLimits} />
        ) : (
          <Text style={styles.title} numberOfLines={1}>
            {t("board.title")}
          </Text>
        )}
        <Key
          label={t("board.settings")}
          icon={SETTINGS_ICON}
          small
          onPress={onSettings}
          testID="board-settings-key"
        />
      </View>
      <View style={styles.tabs} accessibilityRole="tablist">
        <TabLamp
          tab="need"
          count={needYou}
          label={t("board.needYou")}
          selected={tab === "need"}
          flashing={flashing}
          onPress={setWideTab}
          testID="board-count-need-you"
        />
        <TabLamp
          tab="finished"
          count={lists.ready.length}
          label={t("board.finished")}
          selected={tab === "finished"}
          onPress={setWideTab}
          testID="board-count-ready"
        />
        <TabLamp
          tab="working"
          count={lists.working.length}
          label={t("board.working")}
          selected={tab === "working"}
          onPress={setWideTab}
          testID="board-count-working"
        />
      </View>
      {jobs.length > 0 ? (
        <View style={styles.script}>
          <ScriptJobReadout jobs={jobs} onOpen={onScript} />
        </View>
      ) : null}
      <ChatList
        key={tab}
        tab={tab}
        rows={rows}
        todoRows={todoRows}
        olderRows={olderRows}
        selectedKey={selectedKey}
        empty={t(EMPTY[tab])}
      />
      <View style={styles.foot}>
        <View style={styles.footRow}>
          <Key
            label={t("board.newChat")}
            small
            onPress={onNewChat}
            style={styles.half}
            testID="board-new-chat"
          />
          {street ? (
            <Key
              label={t("board.wide.bigStreet")}
              small
              lamp={street.big ? "on" : "off"}
              onPress={street.onPress}
              style={styles.half}
              testID="board-street-size"
            />
          ) : null}
        </View>
        <View style={styles.footRow}>
          <AnswersWindow answers={toSend.answers} chats={toSend.chats} onPress={onReview} />
          <Key
            label={t("board.send")}
            tone={lit ? "lit" : "dark"}
            disabled={!lit || sending}
            onPress={onSend}
            style={styles.send}
            accessibilityLabel={t("board.sendLabel", {
              answers: toSend.answers,
              count: toSend.chats,
            })}
            testID="board-send"
          />
        </View>
      </View>
    </View>
  );
}

/** What SEND takes, beside it; it opens every answer once more before they go. */
function AnswersWindow({
  answers,
  chats,
  onPress,
}: {
  answers: number;
  chats: number;
  onPress: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const none = answers === 0;
  const handlePress = useCallback(() => onPress(), [onPress]);
  return (
    <PressHighlight
      onPress={handlePress}
      disabled={none}
      accessibilityRole="button"
      style={styles.window}
      highlightStyle={styles.windowPressed}
      testID="board-send-review"
    >
      {none ? (
        <Text style={[styles.windowText, styles.windowDim]} numberOfLines={2}>
          {t("board.wide.noAnswers")}
        </Text>
      ) : (
        <>
          <Text style={styles.windowText} numberOfLines={1}>
            {t("board.answersCount", { count: answers })}
          </Text>
          <Text style={styles.windowText} numberOfLines={1}>
            {`${t("board.wide.chatsCount", { count: chats })} ›`}
          </Text>
        </>
      )}
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  panel: {
    flex: 1,
    minHeight: 0,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BOARD.panelBorder,
    backgroundColor: BOARD.panelFace,
    boxShadow: BOARD.panelShadow,
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 10,
    paddingHorizontal: 10,
    paddingBottom: 6,
  },
  title: {
    flex: 1,
    minWidth: 0,
    textAlign: "center",
    color: BOARD.text,
    fontSize: 17,
    fontWeight: "700",
  },
  tabs: {
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 10,
    paddingBottom: 10,
  },
  script: {
    paddingHorizontal: 10,
    paddingBottom: 8,
  },
  foot: {
    gap: 6,
    paddingTop: 10,
    paddingHorizontal: 10,
    paddingBottom: 6,
    borderTopWidth: 1,
    borderTopColor: "#101013",
  },
  footRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8,
  },
  half: {
    // By their words: the two do not fit in even halves of the narrow list.
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    paddingHorizontal: 8,
  },
  window: {
    width: 112,
    justifyContent: "center",
    marginBottom: 4,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: BOARD.window,
    boxShadow: BOARD.windowShadow,
  },
  windowPressed: {
    backgroundColor: "#1d1d12",
  },
  windowText: {
    color: BOARD.lcd,
    fontFamily: theme.fontFamily.mono,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  windowDim: {
    color: BOARD.muted,
    fontWeight: "400",
  },
  send: {
    flex: 1,
    minWidth: 0,
  },
}));
