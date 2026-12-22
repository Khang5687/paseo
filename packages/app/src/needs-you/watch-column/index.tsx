import { useCallback, useMemo, useState, type ReactElement } from "react";
import { ScrollView, Text, View } from "react-native";
import { router, type Href } from "expo-router";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import Inbox from "lucide-react-native/icons/inbox";
import X from "lucide-react-native/icons/x";
import { AppearanceStyleBoundary } from "@/components/appearance-style-boundary";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import { ScreenHeader } from "@/components/headers/screen-header";
import { ScreenTitle } from "@/components/headers/screen-title";
import { ProjectStatusKindDot } from "@/components/sidebar/project-status-dots";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { isWeb } from "@/constants/platform";
import { useToast } from "@/contexts/toast-context";
import type { WorkingChat } from "@/control-board/model";
import { useCompactTimeAgo } from "@/hooks/use-time-ago";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import {
  navigateToLastWorkspace,
  navigateToWorkspace,
  useActiveWorkspaceRef,
} from "@/stores/navigation-active-workspace-store";
import type { Theme } from "@/styles/theme";
import { WindowChromeRegion } from "@/utils/desktop-window";
import { buildNeedsYouRoute } from "@/utils/host-routes";
import { NeedsYouChatSection, NeedsYouFooter } from "../chat-cards";
import { chatLabel, type NeedsYouChat } from "../model";
import { OwnerTodosSection } from "../owner-todos";
import { countAnswers, useAnswerFor } from "../send-every-chat";
import { useNeedsYouChats, useOwnerTodos, useWorkingChats } from "../use-needs-you";
import {
  listWaitingTodos,
  splitOpenChat,
  WATCH_COLUMN_MIN_WINDOW_WIDTH,
  WATCH_COLUMN_WIDTH,
} from "./model";
import { useWatchColumnVisible } from "./provider";
import { useWatchColumnStore } from "./store";

const ThemedInbox = withUnistyles(Inbox);
const ThemedX = withUnistyles(X);
const headerIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const NO_SHORTCUT: never[] = [];

/**
 * The Watch column (owner decision Q626): Needs you kept open at the right of a big window, with
 * who is working under it. The cards, half answers and Send are the Needs you page's own.
 */
export function WatchColumn(): ReactElement | null {
  if (!useWatchColumnVisible()) return null;
  const column = (
    <WindowChromeRegion corners="top-right">
      <WatchColumnContent />
    </WindowChromeRegion>
  );
  // As for the sidebar: web font sizes only refresh on a remount.
  return isWeb ? <AppearanceStyleBoundary>{column}</AppearanceStyleBoundary> : column;
}

function WatchColumnContent(): ReactElement {
  const { t } = useTranslation();
  const openChatKey = useActiveWorkspaceRef()?.key ?? null;
  const chats = useNeedsYouChats();
  const todos = useOwnerTodos();
  const working = useWorkingChats();
  const answerFor = useAnswerFor();
  const { openChat, others } = useMemo(
    () => splitOpenChat(chats, openChatKey),
    [chats, openChatKey],
  );
  const waitingTodos = useMemo(() => listWaitingTodos(todos, others), [others, todos]);
  const { total, answered } = useMemo(() => countAnswers(others, answerFor), [answerFor, others]);

  return (
    <View
      style={styles.column}
      role="complementary"
      aria-label={t("needsYou.watch.title")}
      testID="watch-column"
    >
      <WatchHeader />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <Text style={styles.heading}>{t("needsYou.watch.needsYou", { total: chats.length })}</Text>
        {chats.length === 0 ? <Text style={styles.empty}>{t("needsYou.empty")}</Text> : null}
        {openChat ? <OpenChatLine chat={openChat} /> : null}
        {others.map((chat) => (
          <NeedsYouChatSection key={chat.key} chat={chat} answerFor={answerFor} inColumn />
        ))}
        {waitingTodos.length > 0 ? <OwnerTodosSection rows={waitingTodos} /> : null}
        <View style={styles.divider} />
        <Text style={styles.heading}>{t("needsYou.watch.working", { total: working.length })}</Text>
        {working.length === 0 ? (
          <Text style={styles.empty}>{t("needsYou.watch.nothingWorking")}</Text>
        ) : (
          <View>
            {working.map((chat) => (
              <WorkingRow key={chat.key} chat={chat} selected={chat.key === openChatKey} />
            ))}
          </View>
        )}
      </ScrollView>
      {total > 0 ? (
        <NeedsYouFooter
          chats={others}
          answerFor={answerFor}
          total={total}
          answered={answered}
          inColumn
        />
      ) : null}
    </View>
  );
}

function openNeedsYouPage() {
  router.push(buildNeedsYouRoute() as Href);
}

function WatchHeader(): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const setOpen = useWatchColumnStore((state) => state.setOpen);
  const handleClose = useCallback(() => {
    setOpen(false);
    toast.show(t("needsYou.watch.closed"));
  }, [setOpen, t, toast]);
  const title = useMemo(() => <ScreenTitle>{t("needsYou.watch.title")}</ScreenTitle>, [t]);
  const actions = useMemo(
    () => (
      <>
        <HeaderToggleButton
          onPress={openNeedsYouPage}
          tooltipLabel={t("needsYou.watch.openPage")}
          tooltipKeys={NO_SHORTCUT}
          tooltipSide="bottom"
          accessibilityRole="button"
          accessibilityLabel={t("needsYou.watch.openPage")}
          testID="watch-column-open-page"
        >
          <ThemedInbox size={16} uniProps={headerIconMapping} />
        </HeaderToggleButton>
        <HeaderToggleButton
          onPress={handleClose}
          tooltipLabel={t("needsYou.watch.close")}
          tooltipKeys={NO_SHORTCUT}
          tooltipSide="bottom"
          accessibilityRole="button"
          accessibilityLabel={t("needsYou.watch.close")}
          testID="watch-column-close"
        >
          <ThemedX size={16} uniProps={headerIconMapping} />
        </HeaderToggleButton>
      </>
    ),
    [handleClose, t],
  );
  return <ScreenHeader testID="watch-column-header" left={title} right={actions} />;
}

/** The way back after closing the column: on the Needs you page, while the window has room. */
export function WatchColumnShowButton(): ReactElement | null {
  const { t } = useTranslation();
  const open = useWatchColumnStore((state) => state.open);
  const setOpen = useWatchColumnStore((state) => state.setOpen);
  const { width } = useViewportSnapshot();
  const handleShow = useCallback(() => {
    setOpen(true);
    navigateToLastWorkspace();
  }, [setOpen]);
  if (open || width < WATCH_COLUMN_MIN_WINDOW_WIDTH) return null;
  return (
    <Button variant="outline" size="sm" onPress={handleShow} testID="watch-column-show">
      {t("needsYou.watch.show")}
    </Button>
  );
}

function OpenChatLine({ chat }: { chat: NeedsYouChat }): ReactElement {
  const { t } = useTranslation();
  // The chat can hold several agents; go to the one that asks.
  const agentId = chat.questionGroups[0]?.agentId ?? chat.permissions[0]?.agentId ?? null;
  const { serverId, workspaceId } = chat;
  const handleOpen = useCallback(() => {
    navigateToWorkspace({
      serverId,
      workspaceId,
      ...(agentId ? { target: { kind: "agent" as const, agentId } } : {}),
    });
  }, [agentId, serverId, workspaceId]);
  return (
    <WatchRow
      dot="needsInput"
      title={chatLabel(chat)}
      meta={t("needsYou.watch.openNow")}
      selected
      onPress={handleOpen}
      testID={`watch-open-chat-${workspaceId}`}
    />
  );
}

function WorkingRow({ chat, selected }: { chat: WorkingChat; selected: boolean }): ReactElement {
  const { serverId, workspaceId, runningSince } = chat;
  const since = useMemo(
    () => (runningSince === null ? null : new Date(runningSince)),
    [runningSince],
  );
  const handleOpen = useCallback(() => {
    navigateToWorkspace({ serverId, workspaceId });
  }, [serverId, workspaceId]);
  return (
    <WatchRow
      dot="running"
      title={chatLabel(chat)}
      meta={useCompactTimeAgo(since)}
      selected={selected}
      onPress={handleOpen}
      testID={`watch-working-${workspaceId}`}
    />
  );
}

// docs/hover.md: the plain View tracks hover, the inner press handles the click.
function WatchRow({
  dot,
  title,
  meta,
  selected,
  onPress,
  testID,
}: {
  dot: "needsInput" | "running";
  title: string;
  meta: string;
  selected: boolean;
  onPress: () => void;
  testID: string;
}): ReactElement {
  const [hovered, setHovered] = useState(false);
  const onPointerEnter = useCallback(() => setHovered(true), []);
  const onPointerLeave = useCallback(() => setHovered(false), []);
  return (
    <View style={styles.rowHover} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      <PressHighlight
        accessibilityRole="button"
        aria-selected={selected}
        onPress={onPress}
        style={[styles.row, hovered || selected ? styles.rowActive : null]}
        highlightStyle={styles.rowActive}
        testID={testID}
      >
        <ProjectStatusKindDot kind={dot} />
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.rowMeta}>{meta}</Text>
      </PressHighlight>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  column: {
    width: WATCH_COLUMN_WIDTH,
    flexShrink: 0,
    minHeight: 0,
    borderLeftWidth: theme.borderWidth[1],
    borderLeftColor: theme.colors.border,
    backgroundColor: theme.colors.canvas,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    gap: theme.spacing[4],
    padding: theme.spacing[3],
  },
  heading: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  divider: {
    height: theme.borderWidth[1],
    backgroundColor: theme.colors.border,
  },
  rowHover: {
    position: "relative",
  },
  row: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginHorizontal: -theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  rowActive: {
    backgroundColor: theme.colors.surface2,
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  rowMeta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
