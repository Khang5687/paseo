import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CornerUpRight from "lucide-react-native/icons/corner-up-right";
import MessageCircleQuestion from "lucide-react-native/icons/message-circle-question-mark";
import MessageSquarePlus from "lucide-react-native/icons/message-square-plus";
import Plus from "lucide-react-native/icons/plus";
import X from "lucide-react-native/icons/x";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import invariant from "tiny-invariant";
import { agentComposer } from "@/composer/agent-composer";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { ActionUndoToast } from "@/components/ui/action-undo-toast";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { ToolbarButton, paneContentToolbarIconSize } from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import { usePaneContext, usePaneTarget } from "@/panels/pane-context";
import { definePanel, type PanelPresentation } from "@/panels/panel-registry";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { formatTimeAgo } from "@/utils/time";
import { closeWithUndo } from "./close-with-undo";
import { sideTopicAge, type SideTopic, type SideTopicEntry } from "./model";
import {
  sideTopicsController,
  useAgentSideTopics,
  useSideTopicSelectionStore,
  useSideTopicsStore,
} from "./store";

/** How long a closed topic can be taken back. */
const CLOSE_UNDO_WINDOW_MS = 6000;

const ThemedIcon = withUnistyles(MessageCircleQuestion);
const ThemedPlus = withUnistyles(Plus);
const ThemedX = withUnistyles(X);
const ThemedHideWide = withUnistyles(ChevronRight);
const ThemedHideCompact = withUnistyles(ChevronDown);
const ThemedSend = withUnistyles(ArrowUp);

const btwPanelPresentation = {
  label: (t) => t("btw.tabTitle"),
  subtitle: (t) => t("btw.subtitle"),
  tooltip: (t) => t("btw.subtitle"),
  icon: ThemedIcon,
} satisfies PanelPresentation;

const SELECTED = { selected: true };
const UNSELECTED = { selected: false };

function TopicTab({
  topic,
  active,
  onSelect,
  onClose,
}: {
  topic: SideTopic;
  active: boolean;
  onSelect: (topicId: string) => void;
  onClose: (topicId: string) => void;
}) {
  const { t } = useTranslation();
  const select = useCallback(() => onSelect(topic.id), [onSelect, topic.id]);
  const close = useCallback(() => onClose(topic.id), [onClose, topic.id]);
  return (
    <View style={[styles.tab, active && styles.tabActive]}>
      <PressHighlight
        accessibilityRole="tab"
        accessibilityState={active ? SELECTED : UNSELECTED}
        onPress={select}
        style={styles.tabPress}
        highlightStyle={styles.tabPressed}
        testID={`btw-tab-${topic.id}`}
      >
        {topic.unread && !active ? <View style={styles.dot} testID="btw-tab-dot" /> : null}
        <Text numberOfLines={1} style={[styles.tabLabel, active && styles.tabLabelActive]}>
          {topic.title}
        </Text>
      </PressHighlight>
      {active ? (
        <ToolbarButton label={t("btw.closeTopic")} onPress={close} testID="btw-tab-close">
          <ThemedX size={14} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
      ) : null}
    </View>
  );
}

function EntryRow({ entry }: { entry: SideTopicEntry }) {
  if (entry.kind === "question") {
    return (
      <View style={styles.questionRow}>
        <Text selectable style={styles.question}>
          {entry.text}
        </Text>
      </View>
    );
  }
  if (entry.kind === "answer") {
    return (
      <View style={styles.answer}>
        <MarkdownRenderer text={entry.text} compact selectable />
      </View>
    );
  }
  return <Text style={[styles.notice, entry.kind === "error" && styles.error]}>{entry.text}</Text>;
}

function PanelHeader({ chatTitle }: { chatTitle: string }) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const { host, commands } = usePaneContext();
  // A sheet has its own title and Close, so the panel's would repeat them.
  if (host === "sheet") return null;
  const HideIcon = isCompact ? ThemedHideCompact : ThemedHideWide;
  return (
    <View style={styles.header}>
      <Text numberOfLines={1} style={styles.title}>
        {t("btw.header", { chat: chatTitle })}
      </Text>
      <ToolbarButton
        label={t("btw.hide")}
        onPress={commands.closeCurrentTab}
        compact={isCompact}
        testID="btw-hide"
      >
        <HideIcon size={paneContentToolbarIconSize(isCompact)} uniProps={mutedIconColorMapping} />
      </ToolbarButton>
    </View>
  );
}

/**
 * The panel is opened from its chat and has the chat's name in its own title, so its help says
 * "this chat": a long name twice over would fill a phone's sheet.
 */
function MetaLine({ topic, chatTitle }: { topic: SideTopic | null; chatTitle: string }) {
  const { t } = useTranslation();
  if (!topic)
    return <Text style={styles.meta}>{t("btw.meta.new", { chat: t("btw.thisChat") })}</Text>;
  const age = sideTopicAge(topic);
  if (age.kind === "behind") {
    return (
      <Text style={[styles.meta, styles.metaWarn]} testID="btw-meta">
        {t("btw.meta.behind", { chat: chatTitle, count: age.turns })}
      </Text>
    );
  }
  const questions = topic.entries.filter((entry) => entry.kind === "question").length;
  const parts = [
    t("btw.meta.copyOf", { chat: t("btw.thisChat") }),
    t("btw.meta.questions", { count: questions }),
  ];
  if (age.kind === "asleep") parts.push(t("btw.meta.asleep"));
  if (age.kind === "fresh" && topic.copyMadeAt) {
    parts.push(t("btw.meta.fresh", { ago: formatTimeAgo(new Date(topic.copyMadeAt)) }));
  }
  return (
    <Text style={styles.meta} testID="btw-meta">
      {parts.join(" · ")}
    </Text>
  );
}

function BtwPanel() {
  const { t } = useTranslation();
  const toast = useToast();
  const isCompact = useIsCompactFormFactor();
  const { workspace, commands } = usePaneContext();
  const { closeCurrentTab } = commands;
  const target = usePaneTarget();
  const { serverId } = workspace;
  invariant(target.kind === "btw", "BtwPanel requires a btw target");
  const { agentId } = target;
  const topics = useAgentSideTopics(serverId, agentId);
  const chatTitle = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return agent?.title?.trim() || t("btw.thisChat");
  });
  const selectionKey = `${serverId}:${agentId}`;
  const selected = useSideTopicSelectionStore((state) => state.selected[selectionKey]);
  const select = useSideTopicSelectionStore((state) => state.select);
  // A topic someone closed on another device falls back to the newest one.
  const topic = useMemo(() => {
    if (selected === null) return null;
    return topics.find((entry) => entry.id === selected) ?? topics.at(-1) ?? null;
  }, [selected, topics]);
  const [pending, setPending] = useState<null | "ask" | "summary" | "chat">(null);
  const input = useRef<EditingTextInputHandle>(null);
  const talkRef = useRef<ScrollView>(null);

  const wantsCursor = useSideTopicSelectionStore((state) => state.wantsCursor === selectionKey);
  useEffect(() => {
    if (!wantsCursor) return;
    useSideTopicSelectionStore.getState().cursorTaken();
    input.current?.focus();
  }, [wantsCursor]);

  // Opening a topic is reading it: clear its dot on every device.
  const topicId = topic?.id ?? null;
  const unread = topic?.unread === true;
  useEffect(() => {
    if (!topicId || !unread) return;
    void sideTopicsController.markSeen(serverId, topicId).catch(() => undefined);
  }, [serverId, topicId, unread]);

  const run = useCallback(
    async (kind: "ask" | "summary" | "chat", work: () => Promise<void>) => {
      setPending(kind);
      try {
        await work();
      } catch (error) {
        toast.error(toErrorMessage(error));
      } finally {
        setPending(null);
      }
    },
    [toast],
  );

  const send = useCallback(() => {
    const question = input.current?.getText().trim() ?? "";
    if (!question) return;
    void run("ask", async () => {
      const next = await sideTopicsController.ask(serverId, {
        agentId,
        ...(topic && topic.status === "open" ? { topicId: topic.id } : {}),
        question,
      });
      input.current?.reset();
      select(serverId, agentId, next.id);
    });
  }, [agentId, run, select, serverId, topic]);

  const sendToChat = useCallback(() => {
    if (!topic) return;
    void run("summary", async () => {
      const summary = await sideTopicsController.summary(serverId, topic.id);
      const composer = agentComposer(serverId, agentId);
      composer.insertText(summary);
      // On a phone the sheet covers the message box.
      if (isCompact) closeCurrentTab();
      await composer.focus().catch(() => undefined);
    });
  }, [agentId, closeCurrentTab, isCompact, run, serverId, topic]);

  const makeChat = useCallback(() => {
    if (!topic) return;
    void run("chat", async () => {
      const newAgentId = await sideTopicsController.makeChat(serverId, topic.id);
      navigateToAgent({ serverId, agentId: newAgentId, asTab: true });
    });
  }, [run, serverId, topic]);

  const closeTopic = useCallback(
    (id: string) => {
      closeWithUndo({
        setHidden: (hidden) => useSideTopicsStore.getState().setClosing(id, hidden),
        remove: () => sideTopicsController.close(serverId, id),
        offerUndo: ({ onUndo, onGone }) =>
          toast.show(
            <ActionUndoToast
              message={t("btw.topicClosed")}
              undoLabel={t("btw.undoClose")}
              undoTestID="btw-close-undo"
              onUndo={onUndo}
            />,
            {
              layout: "action",
              durationMs: CLOSE_UNDO_WINDOW_MS,
              testID: "btw-close-toast",
              onDismiss: onGone,
            },
          ),
        onUndone: () => select(serverId, agentId, id),
        onFailed: (error) => toast.error(toErrorMessage(error)),
      });
    },
    [agentId, select, serverId, t, toast],
  );
  const selectTopic = useCallback(
    (id: string) => select(serverId, agentId, id),
    [agentId, select, serverId],
  );
  const newTopic = useCallback(() => {
    select(serverId, agentId, null);
    input.current?.focus();
  }, [agentId, select, serverId]);
  const openMovedChat = useCallback(() => {
    if (topic?.movedToAgentId) {
      navigateToAgent({ serverId, agentId: topic.movedToAgentId, asTab: true });
    }
  }, [serverId, topic?.movedToAgentId]);
  const scrollTalkToEnd = useCallback(() => {
    talkRef.current?.scrollToEnd({ animated: false });
  }, []);

  const iconSize = paneContentToolbarIconSize(isCompact);
  const moved = topic?.status === "moved";
  const hasAnswer = topic?.entries.some((entry) => entry.kind === "answer") === true;

  return (
    <View style={styles.container} testID="btw-panel">
      <PanelHeader chatTitle={chatTitle} />
      {topics.length > 0 ? (
        <View style={styles.tabRow}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.tabs}
            contentContainerStyle={styles.tabsContent}
          >
            {topics.map((entry) => (
              <TopicTab
                key={entry.id}
                topic={entry}
                active={entry.id === topic?.id}
                onSelect={selectTopic}
                onClose={closeTopic}
              />
            ))}
            <ToolbarButton
              label={t("btw.newTopic")}
              onPress={newTopic}
              selected={topic === null}
              compact={isCompact}
              testID="btw-new-topic"
            >
              <ThemedPlus size={iconSize} uniProps={mutedIconColorMapping} />
            </ToolbarButton>
          </ScrollView>
        </View>
      ) : null}
      <MetaLine topic={topic} chatTitle={chatTitle} />
      <ScrollView
        ref={talkRef}
        style={styles.talk}
        contentContainerStyle={styles.talkContent}
        onContentSizeChange={scrollTalkToEnd}
        testID="btw-talk"
      >
        {topic ? (
          topic.entries.map((entry) => <EntryRow key={entry.id} entry={entry} />)
        ) : (
          <Text style={styles.empty}>{t("btw.empty", { chat: t("btw.thisChat") })}</Text>
        )}
        {topic?.answering ? (
          <Text style={styles.notice} testID="btw-answering">
            {t("btw.answering")}
          </Text>
        ) : null}
      </ScrollView>
      {moved ? (
        <View style={styles.footer}>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={CornerUpRight}
            onPress={openMovedChat}
            testID="btw-open-moved"
          >
            {t("btw.openMovedChat")}
          </Button>
        </View>
      ) : (
        <View style={styles.footer}>
          {topic && hasAnswer ? (
            <View style={styles.actions}>
              <Button
                variant="outline"
                size="sm"
                leftIcon={CornerUpRight}
                onPress={sendToChat}
                loading={pending === "summary"}
                disabled={pending !== null || topic.answering}
                testID="btw-send-to-chat"
              >
                {t("btw.sendToChat")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                leftIcon={MessageSquarePlus}
                onPress={makeChat}
                loading={pending === "chat"}
                disabled={pending !== null || topic.answering}
                testID="btw-make-chat"
              >
                {t("btw.makeChat")}
              </Button>
            </View>
          ) : null}
          <View style={styles.replyRow}>
            <View style={styles.replyInputBox}>
              <FormTextInput
                ref={input}
                size="sm"
                multiline
                placeholder={topic ? t("btw.replyPlaceholder") : t("btw.askPlaceholder")}
                accessibilityLabel={topic ? t("btw.replyPlaceholder") : t("btw.askPlaceholder")}
                blurOnSubmit={false}
                returnKeyType="send"
                onSubmitEditing={send}
                frameStyle={styles.replyInput}
                testID="btw-reply-input"
              />
            </View>
            <ToolbarButton
              label={t("btw.send")}
              onPress={send}
              disabled={pending === "ask" || topic?.answering === true}
              compact={isCompact}
              testID="btw-send"
            >
              <ThemedSend size={iconSize} uniProps={mutedIconColorMapping} />
            </ToolbarButton>
          </View>
        </View>
      )}
    </View>
  );
}

export const btwPanelRegistration = definePanel("btw", {
  component: BtwPanel,
  presentation: btwPanelPresentation,
});

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 36,
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1],
    gap: theme.spacing[1],
  },
  title: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  tabRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  tabs: { flex: 1, minWidth: 0 },
  tabsContent: { alignItems: "center", gap: theme.spacing[1], paddingBottom: theme.spacing[1] },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    maxWidth: 200,
    borderRadius: theme.borderRadius.md,
  },
  tabActive: { backgroundColor: theme.colors.surface2 },
  tabPress: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minWidth: 0,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  tabPressed: { backgroundColor: theme.colors.surface1 },
  tabLabel: { flexShrink: 1, fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  tabLabelActive: { color: theme.colors.foreground },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.accent },
  meta: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  metaWarn: { color: theme.colors.statusWarning },
  talk: { flex: 1, minHeight: 0 },
  talkContent: { padding: theme.spacing[3], gap: theme.spacing[3] },
  questionRow: { alignItems: "flex-end" },
  question: {
    maxWidth: "85%",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  answer: { alignSelf: "stretch" },
  notice: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
  error: { color: theme.colors.statusDanger },
  empty: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  footer: {
    gap: theme.spacing[2],
    padding: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  replyRow: { flexDirection: "row", alignItems: "flex-end", gap: theme.spacing[1] },
  replyInputBox: { flex: 1, minWidth: 0 },
  replyInput: { maxHeight: 120 },
}));
