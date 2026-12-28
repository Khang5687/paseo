import { memo, useCallback, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import Check from "lucide-react-native/icons/check";
import { useTranslation } from "react-i18next";
import { Keyboard, Text, View, type ScrollView as NativeScrollView } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import {
  SheetHeaderSubtitle,
  type SheetHeader,
  type SheetKeyboard,
} from "@/components/adaptive-modal-sheet";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useRevealActiveItem } from "@/components/ui/scroll-reveal";
import { ScrollView } from "@/components/ui/scroll-view";
import { useHostQuery } from "@/data/host-query";
import { useDirectoryDemand } from "@/hooks/use-directory-demand";
import { useHardwareKeyboardPresent } from "@/keyboard";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import type { Theme } from "@/styles/theme";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { focusOwnsEnter } from "./focus-owns-enter";
import {
  describeFound,
  findChatByRef,
  listTakers,
  parseChatRef,
  searchTakers,
  type ChatRef,
  type ChatRefProblem,
  type ChatRefResult,
  type TakerBlock,
  type TakerChat,
  type TakerGroup,
  type TakerHost,
} from "./taker-chats";

/** The main agent whose taker the page picks. */
export interface TakerPageTarget {
  serverId: string;
  agentId: string;
  workspaceId: string;
  /** Names the main agent when the box hands over more than one. */
  heading: string | null;
  /** The taker picked now. */
  selected: string;
}

const PAGE_KEYS = ["ArrowDown", "ArrowUp", "Enter", "Escape"];
const NO_WORKSPACES: ReadonlySet<string> = new Set();
const NO_GROUPS: TakerGroup[] = [];
const LOOKUP_TIMEOUT_MS = 15_000;

const ThemedCheck = withUnistyles(Check);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const BLOCK_KEYS = {
  onHold: "saveBeforeArchive.takerOnHold",
  paused: "saveBeforeArchive.takerPaused",
  hidden: "saveBeforeArchive.takerHidden",
  subagent: "saveBeforeArchive.takerSubagent",
  incoming: "saveBeforeArchive.takerIncoming",
  role: "saveBeforeArchive.takerRole",
} as const satisfies Record<TakerBlock, string>;

const PROBLEM_KEYS = {
  notFound: "saveBeforeArchive.idNotFound",
  ambiguous: "saveBeforeArchive.idAmbiguous",
  archived: "saveBeforeArchive.idArchived",
  otherHost: "saveBeforeArchive.idOtherHost",
  leaving: "saveBeforeArchive.idLeaving",
} as const satisfies Record<ChatRefProblem, string>;

export function takerTitle(chat: TakerChat, t: TFunction): string {
  return chat.title ?? t("messageSearch.untitled");
}

/** Where the chat lives: its project, and its workspace when that has a name of its own. */
export function takerPlace(chat: TakerChat, t: TFunction): string {
  const project = chat.projectName ?? t("newWorkspace.fields.noProject");
  const workspace = ownWorkspaceName(chat);
  return workspace ? `${project} · ${workspace}` : project;
}

function ownWorkspaceName(chat: TakerChat): string | null {
  return chat.workspaceName === chat.title ? null : chat.workspaceName;
}

interface PageRows {
  groups: TakerGroup[];
  /** One plain line in place of the rows, or null. */
  notice: string | null;
  /** The rows are the chat a pasted id names, so each says where it lives. */
  byRef: boolean;
}

/** The host's answer for an id this device does not know. */
function useChatByRef(ref: ChatRef | null, host: TakerHost | null) {
  const local = useMemo<ChatRefResult | null>(() => {
    if (!ref || !host) return null;
    const others = Object.entries(useSessionStore.getState().sessions)
      .filter(([serverId]) => serverId !== host.serverId)
      .map(([, session]) => session);
    return findChatByRef(ref, host, others);
  }, [host, ref]);
  const id = local?.kind === "askHost" ? ref!.id : null;
  const { data, error } = useHostQuery({
    serverId: host?.serverId,
    queryKey: ["archive-taker", host?.serverId, id],
    read: (client) => client.fetchAgent({ agentId: id!, timeout: LOOKUP_TIMEOUT_MS }),
    enabled: id !== null,
    retry: false,
    dataShape: "value",
    staleTimeMs: 0,
  });
  return useMemo(() => {
    if (!host || id === null) return { result: local, error: null };
    if (error) return { result: null, error };
    if (data === undefined) return { result: local, error: null };
    // The host also finds a chat by its exact title.
    if (!data?.agent.id.startsWith(id)) {
      return { result: { kind: "problem", problem: "notFound" } as const, error: null };
    }
    const agent = normalizeAgentSnapshot(data.agent, host.serverId);
    const workspace = agent.workspaceId ? host.workspaces.get(agent.workspaceId) : undefined;
    return { result: describeFound(agent, workspace, host), error: null };
  }, [data, error, host, id, local]);
}

function usePageRows(host: TakerHost | null, workspaceId: string | null, query: string): PageRows {
  const { t } = useTranslation();
  const placedAt = useRef(new Map<string, number>());
  const projectId = (workspaceId && host?.workspaces.get(workspaceId)?.projectId) || null;
  const all = useMemo(
    () => (host ? listTakers(host, projectId, placedAt.current) : NO_GROUPS),
    [host, projectId],
  );
  const named = useMemo(() => searchTakers(all, query), [all, query]);
  const ref = useMemo(() => parseChatRef(query), [query]);
  const { result, error } = useChatByRef(ref, host);

  return useMemo<PageRows>(() => {
    if (result?.kind === "chat") {
      const { chat } = result;
      const group = { projectId: chat.projectId, projectName: null, chats: [chat] };
      return { groups: [group], notice: null, byRef: true };
    }
    // Words such as "deadbeef" read as an id too, so a name that holds them wins.
    if (named.length > 0) return { groups: named, notice: null, byRef: false };
    let notice = t("saveBeforeArchive.noChatFound");
    if (error) {
      notice = t("saveBeforeArchive.idLookupFailed", { reason: getErrorMessage(error) });
    } else if (result?.kind === "askHost") notice = t("saveBeforeArchive.idLooking");
    else if (result?.kind === "problem") notice = t(PROBLEM_KEYS[result.problem]);
    return { groups: NO_GROUPS, notice, byRef: false };
  }, [error, named, result, t]);
}

/** The chats of the target's host while the page is open. */
function useTakerHost(
  target: TakerPageTarget | null,
  leavingWorkspaceIds: ReadonlySet<string>,
): TakerHost | null {
  const serverId = target?.serverId ?? null;
  useDirectoryDemand(serverId);
  const agents = useSessionStore((state) =>
    serverId ? state.sessions[serverId]?.agents : undefined,
  );
  const workspaces = useSessionStore((state) =>
    serverId ? state.sessions[serverId]?.workspaces : undefined,
  );
  return useMemo(
    () =>
      serverId && agents && workspaces
        ? { serverId, agents, workspaces, leavingWorkspaceIds }
        : null,
    [agents, leavingWorkspaceIds, serverId, workspaces],
  );
}

/**
 * "Another chat…": the box's own sheet turned into a list of every chat on the host, with one
 * search over names, ids and links. Null while no `target` picks. Mount it with a new key per box.
 */
export function useTakerPage({
  target,
  leaving,
  onPick,
  onBack,
}: {
  target: TakerPageTarget | null;
  /** The workspaces this press archives, on every host. */
  leaving: ReadonlyArray<{ serverId: string; workspaceId: string }>;
  onPick: (agentId: string, chat: TakerChat) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const keyboardPresent = useHardwareKeyboardPresent();
  const serverId = target?.serverId ?? null;
  const leavingWorkspaceIds = useMemo(() => {
    if (!serverId) return NO_WORKSPACES;
    return new Set(leaving.flatMap((w) => (w.serverId === serverId ? [w.workspaceId] : [])));
  }, [leaving, serverId]);
  const host = useTakerHost(target, leavingWorkspaceIds);
  const [query, setQuery] = useState("");
  // The row the arrow keys are on; null for the first one of a search.
  const [activeId, setActiveId] = useState<string | null>(null);
  const rows = usePageRows(host, target?.workspaceId ?? null, query);

  const search = useCallback((text: string) => {
    setQuery(text);
    setActiveId(null);
  }, []);
  const leave = useCallback(() => {
    // Android keeps the keyboard up when the field it types in goes away.
    Keyboard.dismiss();
    search("");
  }, [search]);
  const back = useCallback(() => {
    leave();
    onBack();
  }, [leave, onBack]);
  const agentId = target?.agentId;
  const pick = useCallback(
    (chat: TakerChat) => {
      if (!agentId) return;
      leave();
      onPick(agentId, chat);
    },
    [agentId, leave, onPick],
  );

  const pickable = useMemo(
    () => rows.groups.flatMap((group) => group.chats).filter((chat) => !chat.blocked),
    [rows.groups],
  );
  let active: TakerChat | null = null;
  if (keyboardPresent) {
    active = pickable.find((chat) => chat.id === activeId) ?? null;
    if (!active && query.trim()) active = pickable[0] ?? null;
  }

  const keyboard = useMemo<SheetKeyboard>(
    () => ({
      keys: PAGE_KEYS,
      onKeyDown: (event) => {
        if (event.key === "Escape") {
          back();
          return true;
        }
        if (event.key === "Enter") {
          if (!active || focusOwnsEnter()) return false;
          pick(active);
          return true;
        }
        const at = active ? pickable.indexOf(active) : -1;
        const next = pickable[event.key === "ArrowDown" ? at + 1 : at - 1];
        if (next) setActiveId(next.id);
        return true;
      },
    }),
    [active, back, pick, pickable],
  );
  const heading = target?.heading ?? null;
  const header = useMemo<SheetHeader>(
    () => ({
      title: t("saveBeforeArchive.whoTakesOver"),
      subtitle: heading ? <SheetHeaderSubtitle text={heading} /> : undefined,
      back: { onPress: back },
      search: {
        onChange: search,
        placeholder: t("saveBeforeArchive.otherChatWhy"),
        autoFocus: keyboardPresent,
        testID: "archive-handover-search",
      },
    }),
    [back, heading, keyboardPresent, search, t],
  );

  if (!target) return null;
  return {
    header,
    keyboard,
    body: (
      <TakerList
        rows={rows}
        query={query}
        selected={target.selected}
        activeId={active?.id ?? null}
        onPick={pick}
      />
    ),
  };
}

function TakerList({
  rows,
  query,
  selected,
  activeId,
  onPick,
}: {
  rows: PageRows;
  query: string;
  selected: string;
  activeId: string | null;
  onPick: (chat: TakerChat) => void;
}) {
  const { t } = useTranslation();
  const scrollRef = useRef<NativeScrollView>(null);
  const chats = useMemo(() => rows.groups.flatMap((group) => group.chats), [rows.groups]);
  const { activeItemRef, contentRef, onItemLayout, onViewportLayout, onScroll } =
    useRevealActiveItem({
      activeIndex: activeId === null ? 0 : chats.findIndex((chat) => chat.id === activeId),
      // A new search starts at the top. A chat that comes or goes meanwhile moves nothing.
      listKey: query,
      scrollRef,
    });
  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      keyboardShouldPersistTaps="handled"
      onLayout={onViewportLayout}
      onScroll={onScroll}
      scrollEventThrottle={16}
      testID="archive-handover-list"
    >
      <View ref={contentRef} collapsable={false} style={styles.content}>
        {rows.notice ? (
          <Text style={styles.muted} testID="archive-handover-notice">
            {rows.notice}
          </Text>
        ) : null}
        {rows.groups.map((group) => (
          <View key={group.projectId ?? ""} style={styles.group}>
            {rows.byRef ? null : (
              <Text style={styles.project} numberOfLines={1}>
                {group.projectName ?? t("newWorkspace.fields.noProject")}
              </Text>
            )}
            <View style={settingsStyles.card}>
              {group.chats.map((chat, index) => (
                <TakerListRow
                  key={chat.id}
                  chat={chat}
                  detail={rows.byRef ? takerPlace(chat, t) : ownWorkspaceName(chat)}
                  selected={chat.id === selected}
                  active={chat.id === activeId}
                  withBorder={index > 0}
                  activeItemRef={activeItemRef}
                  onActiveLayout={onItemLayout}
                  onPick={onPick}
                />
              ))}
            </View>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const TakerListRow = memo(function TakerListRow({
  chat,
  detail,
  selected,
  active,
  withBorder,
  activeItemRef,
  onActiveLayout,
  onPick,
}: {
  chat: TakerChat;
  detail: string | null;
  selected: boolean;
  active: boolean;
  withBorder: boolean;
  activeItemRef: React.RefObject<View | null>;
  onActiveLayout: () => void;
  onPick: (chat: TakerChat) => void;
}) {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onPick(chat), [chat, onPick]);
  const disabled = chat.blocked !== null;
  const accessibilityState = useMemo(() => ({ selected, disabled }), [disabled, selected]);
  const rowStyle = useMemo(
    () => [
      styles.row,
      withBorder ? settingsStyles.rowBorder : null,
      active ? styles.rowActive : null,
    ],
    [active, withBorder],
  );
  const title = takerTitle(chat, t);
  return (
    <PressHighlight
      ref={active ? activeItemRef : undefined}
      onLayout={active ? onActiveLayout : undefined}
      style={rowStyle}
      highlightStyle={styles.rowActive}
      onPress={handlePress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={accessibilityState}
      testID={`archive-handover-chat-${chat.id}`}
    >
      <View style={styles.rowText}>
        <Text style={disabled ? styles.titleBlocked : styles.title} numberOfLines={2}>
          {title}
        </Text>
        {detail ? (
          <Text style={styles.muted} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
        {chat.blocked ? (
          <Text style={styles.muted}>{t(BLOCK_KEYS[chat.blocked], { role: chat.role ?? "" })}</Text>
        ) : null}
      </View>
      {selected ? <ThemedCheck size={16} uniProps={mutedColor} /> : null}
    </PressHighlight>
  );
});

const styles = StyleSheet.create((theme) => ({
  scroll: {
    flex: 1,
    flexShrink: 1,
    minHeight: 0,
  },
  content: {
    gap: theme.spacing[4],
    paddingHorizontal: theme.spacing[6],
    paddingVertical: theme.spacing[4],
  },
  group: {
    gap: theme.spacing[2],
  },
  project: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    // One line of text still makes a full touch target.
    minHeight: 44,
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  rowActive: {
    backgroundColor: theme.colors.surface2,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  titleBlocked: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
