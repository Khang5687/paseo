import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { formatWaitingLabel } from "@/background-work/presentation";
import { formatTodoSteps } from "@/background-work/script-job";
import { MenuItem, MenuSeparator } from "@/components/ui/menu";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Shortcut } from "@/components/ui/shortcut";
import {
  type ProjectStatusChat,
  type SidebarProjectEntry,
  useSidebarProjectStatusChats,
} from "@/hooks/use-sidebar-workspaces-list";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { formatWaitingOnLabel } from "@/workspace-status/waiting-label";
import { ProjectStatusKindDot } from "./project-status-dots";

const KIND_LABEL_KEYS: Record<ProjectStatusChat["kind"], string> = {
  needsInput: "sidebar.projectStrip.chatAsking",
  failed: "sidebar.projectStrip.chatFailed",
  attention: "sidebar.projectStrip.chatDone",
  running: "sidebar.projectStrip.chatWorking",
  waiting: "sidebar.projectStrip.chatWaiting",
};

/**
 * A chat's state in a few words: "Asks you", "Working · 3 of 7 steps", "Waiting: Fork build",
 * "Waiting on 5 subagents". The same words its sidebar row shows.
 */
export function describeProjectStatusChat(t: TFunction, chat: ProjectStatusChat): string {
  if (chat.kind === "running" && chat.steps) {
    return `${t(KIND_LABEL_KEYS.running)} · ${formatTodoSteps(chat.steps)}`;
  }
  if (chat.kind === "waiting") {
    if (chat.waitingOn !== null) return formatWaitingLabel(chat.waitingOn);
    const label = chat.wait ? formatWaitingOnLabel(t, chat.wait) : null;
    if (label) return label;
  }
  return t(KIND_LABEL_KEYS[chat.kind]);
}

function openChat(chat: ProjectStatusChat) {
  navigateToWorkspace({ serverId: chat.serverId, workspaceId: chat.workspaceId });
}

function HiddenTag() {
  const { t } = useTranslation();
  return (
    <View style={styles.hiddenTag}>
      <Text style={styles.hiddenTagText} numberOfLines={1}>
        {t("sidebar.projectStrip.chatHidden")}
      </Text>
    </View>
  );
}

/**
 * The top of a project's menu (chip long press, rail right click): one row per chat behind its
 * status dots, in dot order. A row opens its chat, also one folded away in the list. Nothing
 * behind the dots, no rows.
 */
export function ProjectStatusChatsMenuItems({
  project,
  onOpen,
  testIDPrefix,
}: {
  project: SidebarProjectEntry;
  /** After the chat opens: the phone closes the sidebar. */
  onOpen?: () => void;
  testIDPrefix: string;
}): ReactElement | null {
  const chats = useSidebarProjectStatusChats(project);
  if (chats.length === 0) return null;
  return (
    <>
      {chats.map((chat) => (
        <ProjectStatusChatMenuItem
          key={chat.workspaceKey}
          chat={chat}
          onOpen={onOpen}
          testID={`${testIDPrefix}-${chat.workspaceKey}`}
        />
      ))}
      <MenuSeparator />
    </>
  );
}

function ProjectStatusChatMenuItem({
  chat,
  onOpen,
  testID,
}: {
  chat: ProjectStatusChat;
  onOpen?: () => void;
  testID: string;
}) {
  const { t } = useTranslation();
  const leading = useMemo(() => <ProjectStatusKindDot kind={chat.kind} />, [chat.kind]);
  const trailing = useMemo(() => (chat.hidden ? <HiddenTag /> : null), [chat.hidden]);
  const handleSelect = useCallback(() => {
    openChat(chat);
    onOpen?.();
  }, [chat, onOpen]);
  return (
    <MenuItem
      leading={leading}
      description={describeProjectStatusChat(t, chat)}
      trailing={trailing}
      onSelect={handleSelect}
      testID={testID}
    >
      {chat.name}
    </MenuItem>
  );
}

/**
 * The rail's hover card body: the project's name and jump keys, then one row per chat behind its
 * status dots. Clicking a row opens that chat.
 */
export function ProjectStatusChatsCard({
  project,
  chord,
  testID,
}: {
  project: SidebarProjectEntry;
  chord?: ShortcutKey[][] | null;
  testID: string;
}): ReactElement {
  const chats = useSidebarProjectStatusChats(project);
  return (
    <View style={styles.card} testID={testID}>
      <View style={styles.cardHeader}>
        <Text style={styles.cardTitle} numberOfLines={1}>
          {project.projectName}
        </Text>
        {chord ? <Shortcut chord={chord} /> : null}
      </View>
      {chats.map((chat) => (
        <ProjectStatusChatCardRow
          key={chat.workspaceKey}
          chat={chat}
          testID={`${testID}-${chat.workspaceKey}`}
        />
      ))}
    </View>
  );
}

// docs/hover.md: the plain View tracks hover, the inner press handles the click.
function ProjectStatusChatCardRow({ chat, testID }: { chat: ProjectStatusChat; testID: string }) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const onPointerEnter = useCallback(() => setHovered(true), []);
  const onPointerLeave = useCallback(() => setHovered(false), []);
  const handlePress = useCallback(() => openChat(chat), [chat]);
  const state = describeProjectStatusChat(t, chat);
  const hiddenLabel = chat.hidden ? `, ${t("sidebar.projectStrip.chatHidden")}` : "";
  return (
    <View style={styles.rowHover} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={`${chat.name}, ${state}${hiddenLabel}`}
        highlightStyle={styles.rowPressed}
        onPress={handlePress}
        style={[styles.row, hovered ? styles.rowHovered : null]}
        testID={testID}
      >
        <View style={styles.rowDot}>
          <ProjectStatusKindDot kind={chat.kind} />
        </View>
        <View style={styles.rowText}>
          <Text style={styles.rowName} numberOfLines={1}>
            {chat.name}
          </Text>
          <Text style={styles.rowState} numberOfLines={1}>
            {state}
          </Text>
        </View>
        {chat.hidden ? <HiddenTag /> : null}
      </PressHighlight>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    minWidth: 220,
    maxWidth: 320,
    paddingVertical: theme.spacing[1],
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
  },
  cardTitle: {
    flexShrink: 1,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.popoverForeground,
  },
  rowHover: {
    position: "relative",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginHorizontal: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  rowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface2,
  },
  rowDot: {
    width: 16,
    alignItems: "center",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  rowName: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  rowState: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  hiddenTag: {
    flexShrink: 0,
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  hiddenTagText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
