import { useCallback, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { ChatMenuChat } from "./chat-menu-items";

/** Renames one agent and refreshes the lists that show its name. */
export async function renameAgent(input: {
  client: DaemonClient;
  queryClient: QueryClient;
  serverId: string;
  agentId: string;
  name: string;
}): Promise<void> {
  await input.client.updateAgent(input.agentId, { name: input.name.trim() });
  void input.queryClient.invalidateQueries({ queryKey: ["sidebarAgentsList", input.serverId] });
  void input.queryClient.invalidateQueries({ queryKey: ["allAgents", input.serverId] });
}

export interface ChatRename {
  /** Opens the rename dialog on the chat `resolveChat` names when pressed. */
  begin: () => void;
  /** Render this beside the menu: the dialog outlives the menu that opened it. */
  modal: ReactNode;
}

/**
 * The chat menu's Rename: renames the chat itself, not its workspace. The chat is read when
 * Rename is pressed, so a sidebar row does not watch its thread's agents to offer it.
 */
export function useChatRename(resolveChat: () => ChatMenuChat | null, testID: string): ChatRename {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [renaming, setRenaming] = useState<{ chat: ChatMenuChat; title: string } | null>(null);

  const begin = useCallback(() => {
    const chat = resolveChat();
    if (!chat) return;
    const title =
      useSessionStore.getState().sessions[chat.serverId]?.agents.get(chat.agentId)?.title ?? "";
    setRenaming({ chat, title });
  }, [resolveChat]);
  const close = useCallback(() => setRenaming(null), []);
  const submit = useCallback(
    async (name: string) => {
      if (!renaming) return;
      const client = getHostRuntimeStore().getClient(renaming.chat.serverId);
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      await renameAgent({
        client,
        queryClient,
        serverId: renaming.chat.serverId,
        agentId: renaming.chat.agentId,
        name,
      });
    },
    [queryClient, renaming, t],
  );

  // Mounted only while renaming: a sidebar renders one of these per row.
  const modal = renaming ? (
    <AdaptiveRenameModal
      visible
      title={t("workspace.tabs.menu.renameAgent")}
      initialValue={renaming.title}
      submitLabel={t("workspace.tabs.menu.rename")}
      maxLength={200}
      onClose={close}
      onSubmit={submit}
      testID={testID}
    />
  ) : null;

  return { begin, modal };
}
