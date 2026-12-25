import { router, type Href } from "expo-router";
import { useCallback } from "react";
import { leaveBoardFor, openListedChat } from "@/control-board/place-store";
import { findChatAgentId, type ReadyChat } from "@/control-board/ready";
import { markBoardPress } from "@/control-board/scene/scene-store";
import type { WideTab } from "@/control-board/wide/model";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { buildBoardRoute } from "@/utils/host-routes";

/**
 * Opens the full-screen control board (docs/control-board.md); it has no sidebar of its own. Every
 * Board button uses it, so the scene's entry time starts at the press.
 */
export function useOpenBoard(beforeOpen?: () => void): () => void {
  return useCallback(() => {
    markBoardPress();
    beforeOpen?.();
    router.push(buildBoardRoute() as Href);
  }, [beforeOpen]);
}

/** Leaves the board for a chat's own screen, whose header then offers the way back. */
export function openFullChat(chat: { serverId: string; workspaceId: string }): void {
  const { serverId, workspaceId } = chat;
  leaveBoardFor(`${serverId}:${workspaceId}`);
  navigateToWorkspace({ serverId, workspaceId });
}

export type ListedChat = Pick<
  ReadyChat,
  "key" | "serverId" | "workspaceId" | "projectId" | "projectName" | "title"
>;

/**
 * Opens a chat that does not wait on him, on the board; it stays unread until Mark read. `agentId`
 * is the agent that said the last word, null for the chat's own.
 */
export function openChatOnBoard(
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
