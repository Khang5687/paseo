import { Fragment, useCallback, useMemo, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import Archive from "lucide-react-native/icons/archive";
import CheckSquare from "lucide-react-native/icons/square-check-big";
import Circle from "lucide-react-native/icons/circle";
import CircleCheck from "lucide-react-native/icons/circle-check";
import Copy from "lucide-react-native/icons/copy";
import ExternalLink from "lucide-react-native/icons/external-link";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import ImportIcon from "lucide-react-native/icons/import";
import Pencil from "lucide-react-native/icons/pencil";
import Pin from "lucide-react-native/icons/pin";
import PinOff from "lucide-react-native/icons/pin-off";
import Settings from "lucide-react-native/icons/settings";
import Search from "lucide-react-native/icons/search";
import MessagesSquare from "lucide-react-native/icons/messages-square";
import Tag from "lucide-react-native/icons/tag";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSubTrigger,
  type ActionStatus,
} from "@/components/ui/dropdown-menu";
import { Shortcut } from "@/components/ui/shortcut";
import { openChatFind } from "@/agent-stream/chat-find/request";
import { openOwnMessages } from "@/agent-stream/chat-outline/request";
import { useHiddenChatToggle } from "@/hidden-chats/use-hidden-chat";
import { useCopyAgentId } from "@/hooks/use-copy-agent-id";
import { useHostFeature } from "@/runtime/host-features";
import { resolveAgentTaskUrl } from "@/screens/workspace/agent-task-link";
import {
  ChatSpendMenuItems,
  useChatSpendMenuSupported,
  type SpendMenuChat,
} from "@/spend/chat-spend-menu-items";
import { SideTopicsMenuItem } from "@/side-topics/menu-item";
import { useHostSupportsSideTopics } from "@/side-topics/store";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { openExternalUrl } from "@/utils/open-external-url";
import { OpenInFileManagerMenuItem } from "@/workspace/open-in-file-manager/menu-item";
import { WORKSPACE_LABEL_PAGE_ID } from "@/workspace-labels/picker";
import { layoutChatMenu, type ChatMenuGroupId, type ChatMenuItemId } from "./layout";

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const ThemedExternalLink = withUnistyles(ExternalLink);
const ThemedSearch = withUnistyles(Search);
const ThemedMessages = withUnistyles(MessagesSquare);
const ThemedCircleCheck = withUnistyles(CircleCheck);
const ThemedCircle = withUnistyles(Circle);
const ThemedPin = withUnistyles(Pin);
const ThemedPinOff = withUnistyles(PinOff);
const ThemedTag = withUnistyles(Tag);
const ThemedPencil = withUnistyles(Pencil);
const ThemedCopy = withUnistyles(Copy);
const ThemedEyeOff = withUnistyles(EyeOff);
const ThemedEye = withUnistyles(Eye);
const ThemedCheckSquare = withUnistyles(CheckSquare);
const ThemedArchive = withUnistyles(Archive);
const ThemedImport = withUnistyles(ImportIcon);
const ThemedSettings = withUnistyles(Settings);
const ICONS = {
  openTask: <ThemedExternalLink size={16} uniProps={mutedColorMapping} />,
  find: <ThemedSearch size={16} uniProps={mutedColorMapping} />,
  ownMessages: <ThemedMessages size={16} uniProps={mutedColorMapping} />,
  markRead: <ThemedCircleCheck size={16} uniProps={mutedColorMapping} />,
  markUnread: <ThemedCircle size={16} uniProps={mutedColorMapping} />,
  pin: <ThemedPin size={16} uniProps={mutedColorMapping} />,
  unpin: <ThemedPinOff size={16} uniProps={mutedColorMapping} />,
  labels: <ThemedTag size={16} uniProps={mutedColorMapping} />,
  rename: <ThemedPencil size={16} uniProps={mutedColorMapping} />,
  copy: <ThemedCopy size={16} uniProps={mutedColorMapping} />,
  hide: <ThemedEyeOff size={16} uniProps={mutedColorMapping} />,
  show: <ThemedEye size={16} uniProps={mutedColorMapping} />,
  select: <ThemedCheckSquare size={16} uniProps={mutedColorMapping} />,
  archive: <ThemedArchive size={16} uniProps={mutedColorMapping} />,
  importSession: <ThemedImport size={16} uniProps={mutedColorMapping} />,
  setup: <ThemedSettings size={16} uniProps={mutedColorMapping} />,
};

/** The chat This chat talks about. */
export type ChatMenuChat = SpendMenuChat;

export interface ChatMenuArchive {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  status?: ActionStatus;
  pendingLabel?: string;
  shortcutKeys?: ShortcutKey[][] | null;
}

export interface ChatMenuItemsProps {
  /**
   * Null leaves out the rows that need one agent: Pause, By the way, Open task, Find, Your messages,
   * Rename, Copy agent ID, Hide.
   */
  chat: ChatMenuChat | null;
  /** The chat is archived and only being read: leaves out the rows that act on it. */
  readOnly?: boolean;
  /** What Hide from agents' confirm calls the chat; its title when absent. */
  chatName?: string | null;
  /** Builds each row's testID from its slug, so each surface keeps its own ids. */
  testID: (slug: string) => string;
  /** Replaces the default copy, which copies `chat.agentId`. */
  onCopyAgentId?: () => void;
  onRenameChat?: () => void;
  onMarkAsRead?: () => void;
  onMarkAsUnread?: () => void;
  pin?: { pinned: boolean; onToggle: () => void } | null;
  /** The surface carries the workspace labels page (`useWorkspaceLabelMenuPages`). */
  labels?: boolean;
  onSelectChats?: () => void;
  archive?: ChatMenuArchive | null;
  copyPath?: { onSelect: () => void; disabled?: boolean } | null;
  /** Mac app only; the row hides itself elsewhere. */
  openInFileManager?: { serverId: string; path: string | null | undefined } | null;
  onCopyBranchName?: () => void;
  onRenameWorkspace?: () => void;
  importSession?: { onSelect: () => void; disabled?: boolean } | null;
  /** From `useArchivedAgentsMenu`; null when the host cannot list them. */
  archivedAgentsTrigger?: ReactElement | null;
  onShowSetup?: () => void;
  /** Rows under both groups, after a separator: the phone ⋯'s Tabs and tools. */
  footer?: ReactNode;
}

/**
 * The one chat menu (owner decisions Q468-Q476): This chat, then Workspace, in the order
 * `CHAT_MENU_GROUPS` fixes. The sidebar row menu and the top bar ⋯ both render it.
 */
export function ChatMenuItems(props: ChatMenuItemsProps): ReactElement {
  const { t } = useTranslation();
  const { chat, testID, readOnly = false } = props;
  const pauseSupported = useChatSpendMenuSupported(chat);
  const sideTopicsSupported = useHostSupportsSideTopics(chat?.serverId);
  const ownMessagesSupported = useHostFeature(chat?.serverId, "agentTimelinePromptIndex");
  const taskUrl = useSessionStore((state) => {
    const session = chat ? state.sessions[chat.serverId] : undefined;
    if (!chat || !session) return null;
    // The host's agent list leaves out an archived chat; its details are kept apart.
    const agent = session.agents.get(chat.agentId) ?? session.agentDetails.get(chat.agentId);
    return resolveAgentTaskUrl(agent?.labels);
  });
  const hiddenChat = useHiddenChatToggle(chat, props.chatName);
  const copyAgentId = useCopyAgentId();
  const handleCopyAgentId = useCallback(() => {
    if (!chat) return;
    void copyAgentId(
      chat.agentId,
      t("sidebar.workspace.toasts.agentIdCopied", { id: chat.agentId.slice(0, 7) }),
    );
  }, [chat, copyAgentId, t]);
  const handleOpenTask = useCallback(() => {
    if (taskUrl) void openExternalUrl(taskUrl).catch(console.error);
  }, [taskUrl]);
  const handleFind = useCallback(() => {
    if (chat) openChatFind(chat);
  }, [chat]);
  const handleOwnMessages = useCallback(() => {
    if (chat) openOwnMessages(chat);
  }, [chat]);
  const archiveTrailing = useMemo(
    () =>
      props.archive?.shortcutKeys ? <Shortcut chord={props.archive.shortcutKeys} /> : undefined,
    [props.archive?.shortcutKeys],
  );

  const offered: Record<ChatMenuItemId, boolean> = {
    pause: pauseSupported && !readOnly,
    sideTopics: sideTopicsSupported && !readOnly,
    openTask: taskUrl !== null,
    find: chat !== null,
    ownMessages: ownMessagesSupported,
    markRead: Boolean(props.onMarkAsRead || props.onMarkAsUnread),
    pin: Boolean(props.pin),
    labels: Boolean(props.labels),
    renameChat: Boolean(chat && props.onRenameChat),
    copyAgentId: Boolean(chat || props.onCopyAgentId),
    hideFromAgents: hiddenChat !== null && !readOnly,
    select: Boolean(props.onSelectChats),
    archive: Boolean(props.archive),
    copyPath: Boolean(props.copyPath),
    openInFileManager: Boolean(props.openInFileManager),
    copyBranchName: Boolean(props.onCopyBranchName),
    renameWorkspace: Boolean(props.onRenameWorkspace),
    importSession: Boolean(props.importSession),
    archivedAgents: Boolean(props.archivedAgentsTrigger),
    showSetup: Boolean(props.onShowSetup),
  };
  const groups = layoutChatMenu(
    new Set((Object.keys(offered) as ChatMenuItemId[]).filter((id) => offered[id])),
  );

  // One render per row, each its own small function: a single switch over every row grew past
  // the complexity limit.
  const { pin, archive, copyPath, openInFileManager, importSession } = props;
  const renderRow: Record<ChatMenuItemId, () => ReactNode> = {
    pause: () => (chat ? <ChatSpendMenuItems chat={chat} testID={testID} /> : null),
    sideTopics: () =>
      chat ? (
        <SideTopicsMenuItem
          serverId={chat.serverId}
          agentId={chat.agentId}
          testID={testID("by-the-way")}
        />
      ) : null,
    openTask: () => (
      <DropdownMenuItem
        testID={testID("open-task")}
        leading={ICONS.openTask}
        onSelect={handleOpenTask}
      >
        {t("workspace.header.actions.openTask")}
      </DropdownMenuItem>
    ),
    find: () => (
      <DropdownMenuItem testID={testID("find")} leading={ICONS.find} onSelect={handleFind}>
        {t("chatMenu.find")}
      </DropdownMenuItem>
    ),
    ownMessages: () => (
      <DropdownMenuItem
        testID={testID("own-messages")}
        leading={ICONS.ownMessages}
        onSelect={handleOwnMessages}
      >
        {t("chatOutline.title")}
      </DropdownMenuItem>
    ),
    markRead: () => (
      <MarkReadItems
        testID={testID}
        onMarkAsRead={props.onMarkAsRead}
        onMarkAsUnread={props.onMarkAsUnread}
      />
    ),
    pin: () =>
      pin ? (
        <DropdownMenuItem
          testID={testID("pin")}
          leading={pin.pinned ? ICONS.unpin : ICONS.pin}
          onSelect={pin.onToggle}
        >
          {pin.pinned ? t("sidebar.workspace.actions.unpin") : t("sidebar.workspace.actions.pin")}
        </DropdownMenuItem>
      ) : null,
    labels: () => (
      <DropdownMenuSubTrigger
        id={WORKSPACE_LABEL_PAGE_ID}
        leading={ICONS.labels}
        testID={testID("labels")}
      >
        {t("workspaceLabels.title")}
      </DropdownMenuSubTrigger>
    ),
    renameChat: () => (
      <DropdownMenuItem
        testID={testID("rename-chat")}
        leading={ICONS.rename}
        onSelect={props.onRenameChat}
      >
        {t("workspace.tabs.menu.renameChat")}
      </DropdownMenuItem>
    ),
    copyAgentId: () => (
      <DropdownMenuItem
        testID={testID("copy-agent-id")}
        leading={ICONS.copy}
        onSelect={props.onCopyAgentId ?? handleCopyAgentId}
      >
        {t("sidebar.workspace.actions.copyAgentId")}
      </DropdownMenuItem>
    ),
    hideFromAgents: () =>
      hiddenChat ? (
        <DropdownMenuItem
          testID={testID(hiddenChat.hidden ? "show-to-agents" : "hide-from-agents")}
          leading={hiddenChat.hidden ? ICONS.show : ICONS.hide}
          onSelect={hiddenChat.toggle}
        >
          {hiddenChat.hidden ? t("hiddenChats.show") : t("hiddenChats.hide")}
        </DropdownMenuItem>
      ) : null,
    select: () => (
      <DropdownMenuItem
        testID={testID("select")}
        leading={ICONS.select}
        onSelect={props.onSelectChats}
      >
        {t("sidebar.workspace.actions.select")}
      </DropdownMenuItem>
    ),
    archive: () =>
      archive ? (
        <DropdownMenuItem
          testID={testID("archive")}
          leading={ICONS.archive}
          trailing={archiveTrailing}
          disabled={archive.disabled}
          status={archive.status}
          pendingLabel={archive.pendingLabel}
          onSelect={archive.onSelect}
        >
          {archive.label}
        </DropdownMenuItem>
      ) : null,
    copyPath: () =>
      copyPath ? (
        <DropdownMenuItem
          testID={testID("copy-path")}
          leading={ICONS.copy}
          disabled={copyPath.disabled}
          onSelect={copyPath.onSelect}
        >
          {t("sidebar.workspace.actions.copyPath")}
        </DropdownMenuItem>
      ) : null,
    openInFileManager: () =>
      openInFileManager ? (
        <OpenInFileManagerMenuItem
          serverId={openInFileManager.serverId}
          path={openInFileManager.path}
          testID={testID("open-folder")}
        />
      ) : null,
    copyBranchName: () => (
      <DropdownMenuItem
        testID={testID("copy-branch-name")}
        leading={ICONS.copy}
        onSelect={props.onCopyBranchName}
      >
        {t("sidebar.workspace.actions.copyBranchName")}
      </DropdownMenuItem>
    ),
    renameWorkspace: () => (
      <DropdownMenuItem
        testID={testID("rename")}
        leading={ICONS.rename}
        onSelect={props.onRenameWorkspace}
      >
        {t("sidebar.workspace.actions.rename")}
      </DropdownMenuItem>
    ),
    importSession: () =>
      importSession ? (
        <DropdownMenuItem
          testID={testID("import-agent")}
          leading={ICONS.importSession}
          disabled={importSession.disabled}
          onSelect={importSession.onSelect}
        >
          {t("workspace.header.actions.importSession")}
        </DropdownMenuItem>
      ) : null,
    archivedAgents: () => props.archivedAgentsTrigger,
    showSetup: () => (
      <DropdownMenuItem
        testID={testID("show-setup")}
        leading={ICONS.setup}
        onSelect={props.onShowSetup}
      >
        {t("workspace.header.actions.showSetup")}
      </DropdownMenuItem>
    ),
  };

  return (
    <>
      {groups.map((group, index) => (
        <Fragment key={group.id}>
          {index > 0 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuLabel testID={testID(`group-${group.id}`)}>
            {t(GROUP_TITLE_KEYS[group.id])}
          </DropdownMenuLabel>
          {group.items.map((id) => (
            <Fragment key={id}>{renderRow[id]()}</Fragment>
          ))}
        </Fragment>
      ))}
      {props.footer ? (
        <>
          {groups.length > 0 ? <DropdownMenuSeparator /> : null}
          {props.footer}
        </>
      ) : null}
    </>
  );
}

const GROUP_TITLE_KEYS = {
  chat: "chatMenu.thisChat",
  workspace: "chatMenu.workspace",
} as const satisfies Record<ChatMenuGroupId, string>;

function MarkReadItems({
  testID,
  onMarkAsRead,
  onMarkAsUnread,
}: {
  testID: (slug: string) => string;
  onMarkAsRead?: () => void;
  onMarkAsUnread?: () => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <>
      {onMarkAsRead ? (
        <DropdownMenuItem
          testID={testID("mark-as-read")}
          leading={ICONS.markRead}
          onSelect={onMarkAsRead}
        >
          {t("sidebar.workspace.actions.markAsRead")}
        </DropdownMenuItem>
      ) : null}
      {onMarkAsUnread ? (
        <DropdownMenuItem
          testID={testID("mark-as-unread")}
          leading={ICONS.markUnread}
          onSelect={onMarkAsUnread}
        >
          {t("sidebar.workspace.actions.markAsUnread")}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
