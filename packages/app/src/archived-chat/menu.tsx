import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import MessageSquare from "lucide-react-native/icons/message-square";
import { withUnistyles } from "react-native-unistyles";
import { openArchivedWorkspace, type ArchivedWorkspace } from "@/archived-workspaces";
import { ChatMenuItems, type ChatMenuChat } from "@/chat-menu/chat-menu-items";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  extraMutedIconColorMapping,
  iconButtonChromeGlyphSize,
  useIconButtonChromeStyle,
} from "@/components/ui/icon-button-chrome";
import { mutedIconColorMapping } from "@/components/ui/icon-color";

const ThemedEllipsis = withUnistyles(Ellipsis);
const ThemedMessageSquare = withUnistyles(MessageSquare);
const CHAT_ICON = <ThemedMessageSquare size={16} uniProps={mutedIconColorMapping} />;
// The header row has no room to grow sideways; see COMPACT_HEADER_BUTTON_HIT_SLOP.
const HIT_SLOP = { top: 8, bottom: 8 } as const;

function headerTestID(slug: string): string {
  return `workspace-header-${slug}`;
}

/** The ⋯ of an archived chat: the chat menu's reading rows, then the workspace's other chats. */
export function ArchivedChatMenu({
  chat,
  workspace,
}: {
  chat: ChatMenuChat;
  workspace: ArchivedWorkspace | null;
}) {
  const { t } = useTranslation();
  const triggerStyle = useIconButtonChromeStyle({ size: "large" });
  const others = useMemo(
    () => workspace?.agents.filter((agent) => agent.id !== chat.agentId) ?? [],
    [chat.agentId, workspace],
  );
  return (
    <DropdownMenu compactMode="sheet">
      <DropdownMenuTrigger
        testID="workspace-header-menu-trigger"
        style={triggerStyle}
        hitSlop={HIT_SLOP}
        accessibilityRole="button"
        accessibilityLabel={t("workspace.header.actions.workspaceActions")}
      >
        <ThemedEllipsis
          size={iconButtonChromeGlyphSize("large")}
          uniProps={extraMutedIconColorMapping}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        width={260}
        testID="workspace-header-menu"
        sheetTitle={t("workspace.header.actions.workspaceActions")}
      >
        <ChatMenuItems
          readOnly
          chat={chat}
          testID={headerTestID}
          footer={
            workspace && others.length > 0 ? (
              <>
                <DropdownMenuLabel>{t("agentPanel.archived.otherChats")}</DropdownMenuLabel>
                {others.map((agent) => (
                  <OtherChatItem
                    key={agent.id}
                    workspace={workspace}
                    agentId={agent.id}
                    title={agent.title}
                  />
                ))}
              </>
            ) : null
          }
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function OtherChatItem({
  workspace,
  agentId,
  title,
}: {
  workspace: ArchivedWorkspace;
  agentId: string;
  title: string | null;
}) {
  const { t } = useTranslation();
  const handleSelect = useCallback(
    () => openArchivedWorkspace(workspace, agentId),
    [agentId, workspace],
  );
  return (
    <DropdownMenuItem
      testID={headerTestID(`other-chat-${agentId}`)}
      leading={CHAT_ICON}
      onSelect={handleSelect}
    >
      {title ?? t("messageSearch.untitled")}
    </DropdownMenuItem>
  );
}
