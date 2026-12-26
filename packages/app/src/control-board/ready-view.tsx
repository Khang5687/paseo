import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Text, View, type LayoutChangeEvent } from "react-native";
import { ScopedTheme, StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useToast } from "@/contexts/toast-context";
import { useFetchQuery } from "@/data/query";
import { getHostRuntimeStore, useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useAnswerField } from "./answer-typing";
import { useIdleWords } from "./away-line";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { openChatOnBoard } from "./open";
import { ElapsedReadout, HostChip, Lamp } from "./parts";
import { setReadyExpanded, useBoardPlace, type ReadyFilter } from "./place-store";
import { ReadyPictureKey } from "./markup-pad";
import {
  createReadyActions,
  lastReplyText,
  plainReplyText,
  listReadyChats,
  type ReadyChat,
} from "./ready";
import {
  boardReplyKey,
  saveBoardReply,
  setReplying,
  useBoardReplies,
  type BoardReply,
} from "./reply-store";
import { SendFailureNote } from "./send-failure-note";
import { BigViewHead, KeptScrollView, ProjectLink } from "./view-parts";
import { boardText } from "./text-size";

// The READY list in the big area (docs/control-board.md): failed chats first, then finished ones,
// oldest first. Each row shows the last reply (or why it failed) and has Reply, Open and Mark read.
// Opening a row's whole reply clears nothing; only Mark read does.

const REPLY_TIMELINE_ROWS = 40;
const COLLAPSED_LINES = 3;

export function useReadyChats(): ReadyChat[] {
  const sessions = useSessionStore((state) => state.sessions);
  return useMemo(() => listReadyChats(sessions), [sessions]);
}

export function filterReady(chats: readonly ReadyChat[], filter: ReadyFilter): ReadyChat[] {
  if (filter === "all") return [...chats];
  return chats.filter((chat) => chat.kind === filter);
}

function clearAttention(serverId: string, agentIds: string[]): Promise<void> {
  const client = getHostRuntimeStore().getClient(serverId);
  return client ? client.clearAgentAttention(agentIds) : Promise.resolve();
}

/** What a READY chat's keys do; a Mark read the host refuses says so in a toast. */
export function useReadyActions() {
  const { t } = useTranslation();
  const toast = useToast();
  return useMemo(
    () =>
      createReadyActions({
        clearAttention: (serverId, agentIds) => {
          clearAttention(serverId, agentIds).catch(() => toast.error(t("board.markReadFailed")));
        },
        setExpanded: setReadyExpanded,
      }),
    [t, toast],
  );
}

function openReadyChat(chat: ReadyChat): void {
  openChatOnBoard(chat, chat.replyAgentId, { tab: "finished" });
}

/** The last thing a finished chat said; null for one that failed or said nothing. */
export function useLastReply(chat: ReadyChat) {
  const client = useHostRuntimeClient(chat.serverId);
  const agentId = chat.replyAgentId ?? "";
  return useFetchQuery<string | null>({
    queryKey: ["board-last-reply", chat.serverId, agentId, chat.since],
    queryFn: async () => {
      if (!client) return null;
      const page = await client.fetchAgentTimeline(agentId, {
        direction: "tail",
        limit: REPLY_TIMELINE_ROWS,
        projection: "projected",
      });
      return lastReplyText(page.entries);
    },
    enabled: Boolean(client && chat.replyAgentId && chat.kind === "finished"),
    dataShape: "value",
    staleTimeMs: 60_000,
  });
}

export function ReadyView({
  chats,
  filter,
  reply,
  hostLabels,
  phone,
  onClose,
}: {
  chats: readonly ReadyChat[];
  filter: ReadyFilter;
  /** A reply he changes whose agent has no row here. */
  reply: BoardReply | null;
  hostLabels: ReadonlyMap<string, string>;
  phone: boolean;
  /** Null on the wide board, whose head has Close. */
  onClose: (() => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  const idle = useIdleWords("board.readyNone");
  const shown = useMemo(() => filterReady(chats, filter), [chats, filter]);
  const labelOf = (serverId: string) => hostLabels.get(serverId) ?? serverId;
  const rows = (
    <>
      {reply ? (
        <ChangedReplyRow key={reply.key} reply={reply} hostLabel={labelOf(reply.serverId)} />
      ) : null}
      {shown.map((chat) => (
        <ReadyRow key={chat.key} chat={chat} hostLabel={labelOf(chat.serverId)} />
      ))}
      {shown.length > 0 || reply || idle === null ? null : <Text style={styles.none}>{idle}</Text>}
    </>
  );
  return (
    <View style={phone ? styles.viewPhone : styles.view} testID="board-ready-view">
      <BigViewHead title={t("board.ready")} count={shown.length} onClose={onClose} />
      {phone ? (
        <View style={styles.rows}>{rows}</View>
      ) : (
        <KeptScrollView area={`ready:${filter}`} style={styles.scroll} contentStyle={styles.rows}>
          {rows}
        </KeptScrollView>
      )}
    </View>
  );
}

function ReadyBody({ chat }: { chat: ReadyChat }): ReactElement {
  const { t } = useTranslation();
  const expanded = useBoardPlace((state) => state.expanded.has(chat.key));
  const reply = useLastReply(chat);
  if (chat.kind === "failed") {
    return (
      <Text style={styles.error} testID={`board-ready-error-${chat.workspaceId}`}>
        {chat.error ?? t("board.failedNoReason")}
      </Text>
    );
  }
  const text = reply.data ?? null;
  if (!text) {
    return (
      <Text style={styles.muted}>
        {reply.isLoading ? t("board.loadingReply") : t("board.noReply")}
      </Text>
    );
  }
  return <ReplyWords chat={chat} words={plainReplyText(text)} expanded={expanded} />;
}

/** More than the first lines ever hold, at any width and text size. */
const PREVIEW_LENGTH = 2000;

/** The first lines of the reply, and the key for the rest while there is more. */
function ReplyWords({
  chat,
  words,
  expanded,
}: {
  chat: ReadyChat;
  words: string;
  expanded: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const handleToggle = useCallback(
    () => setReadyExpanded(chat.key, !expanded),
    [chat.key, expanded],
  );
  const heights = useRef({ shown: 0, whole: 0 });
  const [isCut, setIsCut] = useState(false);
  const compare = useCallback(() => {
    const { shown, whole } = heights.current;
    if (shown > 0 && whole > 0) setIsCut(whole > shown + 1);
  }, []);
  const handleShown = useCallback(
    (event: LayoutChangeEvent) => {
      heights.current.shown = event.nativeEvent.layout.height;
      compare();
    },
    [compare],
  );
  const handleWhole = useCallback(
    (event: LayoutChangeEvent) => {
      heights.current.whole = event.nativeEvent.layout.height;
      compare();
    },
    [compare],
  );
  const testID = `board-ready-text-${chat.workspaceId}`;
  if (expanded) {
    return (
      <PressHighlight
        onPress={handleToggle}
        accessibilityRole="button"
        accessibilityState={EXPANDED}
        accessibilityLabel={t("board.showLess")}
        testID={`board-ready-reply-${chat.workspaceId}`}
        style={styles.replyBox}
        highlightStyle={styles.replyBoxPressed}
      >
        <Text style={styles.replyText} testID={testID}>
          {words}
        </Text>
        <Text style={styles.more}>{t("board.showLess")}</Text>
      </PressHighlight>
    );
  }
  return (
    <PressHighlight
      onPress={handleToggle}
      disabled={!isCut}
      accessibilityRole={isCut ? "button" : undefined}
      accessibilityState={isCut ? COLLAPSED : undefined}
      accessibilityLabel={isCut ? t("board.showMore") : undefined}
      testID={`board-ready-reply-${chat.workspaceId}`}
      style={styles.replyBox}
      highlightStyle={styles.replyBoxPressed}
    >
      <View style={styles.replyStart} onLayout={handleShown}>
        <Text style={styles.replyText} onLayout={handleWhole} testID={testID}>
          {words.slice(0, PREVIEW_LENGTH)}
        </Text>
      </View>
      {isCut ? <Text style={styles.more}>{t("board.showMore")}</Text> : null}
    </PressHighlight>
  );
}

const EXPANDED = { expanded: true };
const COLLAPSED = { expanded: false };

/** Where a READY chat's reply is kept; null while the chat has no agent. */
function replyKeyOf({ serverId, workspaceId, replyAgentId }: ReadyChat): string | null {
  return replyAgentId ? boardReplyKey({ serverId, workspaceId, agentId: replyAgentId }) : null;
}

/** The saved words, and a key that changes when they changed anywhere but in the box. */
function useReplyWords(replyKey: string) {
  const text = useBoardReplies((state) => state.replies[replyKey]?.text ?? "");
  const [fieldKey, setFieldKey] = useState(0);
  const typed = useRef(text);
  useEffect(() => {
    // Blank words are no reply, so the store has none.
    if (typed.current === text || (!text && !typed.current.trim())) return;
    typed.current = text;
    setFieldKey((key) => key + 1);
  }, [text]);
  return { text, fieldKey, typed };
}

function ReplyBox({
  chat,
  agentId,
  field,
}: {
  chat: ReadyChat;
  agentId: string;
  field: ReturnType<typeof useAnswerField>;
}): ReactElement {
  const { t } = useTranslation();
  const { serverId, workspaceId } = chat;
  const { text, fieldKey, typed } = useReplyWords(
    boardReplyKey({ serverId, workspaceId, agentId }),
  );
  const handleChange = useCallback(
    (value: string) => {
      typed.current = value;
      saveBoardReply({
        serverId: chat.serverId,
        workspaceId: chat.workspaceId,
        agentId,
        projectName: chat.projectName,
        title: chat.title,
        text: value,
      });
    },
    [agentId, chat.projectName, chat.serverId, chat.title, chat.workspaceId, typed],
  );
  return (
    <View ref={field.row} style={styles.replyField} collapsable={false}>
      <ScopedTheme name="dark">
        <FormTextInput
          ref={field.box}
          resetKey={`${chat.key}:${fieldKey}`}
          initialValue={text}
          onChangeText={handleChange}
          onFocus={field.onFocus}
          onBlur={field.onBlur}
          placeholder={t("board.replyPlaceholder")}
          multiline
          disableFullscreenUI
          size="md"
          frameStyle={styles.field}
          inputStyle={styles.fieldText}
          accessibilityLabel={t("board.replyTo", { title: chat.title })}
          testID={`board-ready-reply-text-${chat.workspaceId}`}
        />
      </ScopedTheme>
      <Text style={styles.muted}>
        {text.trim() ? t("board.replyGoesWithSend") : t("board.replyHint")}
      </Text>
    </View>
  );
}

function RowPlace({ chat, hostLabel }: { chat: ReadyChat; hostLabel: string }): ReactElement {
  return (
    <View style={styles.rowSub}>
      <ProjectLink
        serverId={chat.serverId}
        projectId={chat.projectId}
        name={chat.projectName}
        textStyle={styles.projectText}
        testID={`board-ready-project-${chat.workspaceId}`}
      />
      <HostChip label={hostLabel} small />
    </View>
  );
}

/** Why the last SEND did not bring his reply to the chat, while the reply still waits. */
function ReplyNotSent({ chat }: { chat: ReadyChat }): ReactElement | null {
  const replyKey = replyKeyOf(chat) ?? "";
  const waits = useBoardReplies((state) => replyKey in state.replies);
  const failure = useBoardPlace((state) => state.sendFailures[replyKey]);
  if (!failure || !waits) return null;
  return <SendFailureNote failure={failure} testID={`board-not-sent-${chat.workspaceId}`} />;
}

/**
 * A reply he changes whose agent has no READY row: the chat went on with a new agent, or he read it
 * meanwhile. It shows what that agent said last over his words, and it stays while he empties them.
 */
function ChangedReplyRow({
  reply,
  hostLabel,
}: {
  reply: BoardReply;
  hostLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const { serverId, workspaceId, agentId, projectName, title } = reply;
  const projectId = useSessionStore(
    ({ sessions }) => sessions[serverId]?.workspaces.get(workspaceId)?.projectId ?? null,
  );
  const chat = useMemo<ReadyChat>(
    () => ({
      key: reply.key,
      serverId,
      workspaceId,
      projectId,
      projectName,
      title,
      kind: "finished",
      since: null,
      unreadAgentIds: [],
      replyAgentId: agentId,
      error: null,
    }),
    [agentId, projectId, projectName, reply.key, serverId, title, workspaceId],
  );
  const handleOpen = useCallback(
    () =>
      openChatOnBoard({ ...chat, key: `${serverId}:${workspaceId}` }, agentId, { tab: "finished" }),
    [agentId, chat, serverId, workspaceId],
  );
  const field = useAnswerField(true);
  return (
    <View
      ref={field.card}
      collapsable={false}
      style={styles.row}
      testID={`board-changed-reply-${workspaceId}`}
    >
      <View style={styles.rowHead}>
        <Text style={styles.title} numberOfLines={2}>
          {title}
        </Text>
      </View>
      <RowPlace chat={chat} hostLabel={hostLabel} />
      <ReadyBody chat={chat} />
      <ReplyNotSent chat={chat} />
      <ReplyBox chat={chat} agentId={agentId} field={field} />
      <View style={styles.keys}>
        <Key
          label={t("board.open")}
          small
          onPress={handleOpen}
          testID={`board-changed-reply-open-${workspaceId}`}
        />
      </View>
    </View>
  );
}

export function ReadyRow({
  chat,
  hostLabel,
}: {
  chat: ReadyChat;
  hostLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const replying = useBoardReplies((state) => state.replying.has(chat.key));
  const replyKey = replyKeyOf(chat);
  const hasReply = useBoardReplies((state) => replyKey !== null && replyKey in state.replies);
  const lastReply = useLastReply(chat);
  const actions = useReadyActions();
  const handleMarkRead = useCallback(() => actions.markRead(chat), [actions, chat]);
  const handleOpen = useCallback(() => openReadyChat(chat), [chat]);
  const handleReply = useCallback(() => setReplying(chat.key, !replying), [chat.key, replying]);
  const failed = chat.kind === "failed";
  const replyTo = replying ? chat.replyAgentId : null;
  const field = useAnswerField(replyTo !== null);
  return (
    <View
      ref={field.card}
      collapsable={false}
      style={[styles.row, failed ? styles.rowFailed : null]}
      testID={`board-ready-${chat.workspaceId}`}
    >
      <View style={styles.rowHead}>
        <View style={[styles.kindLamp, failed ? styles.kindLampFailed : null]}>
          <Lamp on tone={failed ? "red" : "green"} small />
          <Text style={[styles.kind, failed ? styles.kindFailed : null]}>
            {failed ? t("board.failed") : t("board.finished")}
          </Text>
        </View>
        <Text style={styles.title} numberOfLines={2}>
          {chat.title}
        </Text>
        {chat.since === null ? null : (
          <ElapsedReadout
            since={chat.since}
            tone={failed ? "ask" : "green"}
            textStyle={styles.ago}
          />
        )}
      </View>
      <RowPlace chat={chat} hostLabel={hostLabel} />
      <ReadyBody chat={chat} />
      <ReplyNotSent chat={chat} />
      {replyTo ? <ReplyBox chat={chat} agentId={replyTo} field={field} /> : null}
      <View style={styles.keys}>
        <Key
          label={t("board.reply")}
          small
          lamp={hasReply ? "on" : "off"}
          onPress={handleReply}
          testID={`board-ready-reply-key-${chat.workspaceId}`}
        />
        <Key
          label={t("board.open")}
          small
          onPress={handleOpen}
          testID={`board-ready-open-${chat.workspaceId}`}
        />
        <Key
          label={t("board.markRead")}
          small
          onPress={handleMarkRead}
          testID={`board-ready-mark-read-${chat.workspaceId}`}
        />
        <ReadyPictureKey chat={chat} reply={lastReply.data ?? null} />
      </View>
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
  rows: {
    gap: 10,
    paddingBottom: 8,
  },
  none: {
    color: BOARD.muted,
    fontSize: boardText(theme, 15),
    paddingHorizontal: 6,
  },
  row: {
    gap: 8,
    paddingTop: 12,
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BOARD.cardBorder,
    backgroundColor: BOARD.card,
  },
  rowFailed: {
    borderColor: "#5b2323",
  },
  rowHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  kindLamp: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    minHeight: 24,
    borderRadius: 12,
    backgroundColor: "#0f241b",
  },
  kindLampFailed: {
    backgroundColor: "#3a1414",
  },
  kind: {
    color: BOARD.greenText,
    fontSize: boardText(theme, 11),
    fontWeight: "800",
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  kindFailed: {
    color: "#fecaca",
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: BOARD.cardTitle,
    fontSize: boardText(theme, 16),
    fontWeight: "600",
  },
  ago: {
    fontSize: boardText(theme, 13),
  },
  rowSub: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 10,
  },
  projectText: {
    fontSize: boardText(theme, 13.5),
  },
  error: {
    color: BOARD.red,
    fontSize: boardText(theme, 15),
    lineHeight: boardText(theme, 21),
    fontFamily: theme.fontFamily.mono,
  },
  muted: {
    color: BOARD.muted,
    fontSize: boardText(theme, 13),
  },
  replyBox: {
    gap: 4,
    paddingVertical: 8,
    paddingHorizontal: 10,
    marginHorizontal: -10,
    borderRadius: 8,
    minHeight: 44,
  },
  replyBoxPressed: {
    backgroundColor: "rgba(255,255,255,0.04)",
  },
  replyText: {
    color: BOARD.cardBody,
    fontSize: boardText(theme, 15),
    lineHeight: boardText(theme, 21),
  },
  replyStart: {
    maxHeight: boardText(theme, 21) * COLLAPSED_LINES,
    overflow: "hidden",
  },
  more: {
    color: BOARD.tagText,
    fontSize: boardText(theme, 12.5),
    fontWeight: "700",
  },
  replyField: {
    gap: 6,
  },
  field: {
    minHeight: 88,
    borderWidth: 1,
    borderColor: BOARD.fieldBorder,
    borderRadius: 10,
    backgroundColor: BOARD.field,
    boxShadow: "inset 0 2px 4px rgba(0,0,0,0.6)",
  },
  fieldText: {
    color: BOARD.text,
    fontSize: boardText(theme, 16),
  },
  keys: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    paddingTop: 2,
  },
}));
