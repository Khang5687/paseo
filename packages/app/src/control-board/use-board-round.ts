import { useEffect, useMemo, useRef } from "react";
import type { NeedsYouChat } from "@/needs-you/model";
import { useSessionStore } from "@/stores/session-store";
import {
  pickAskingAgent,
  resolveBoardRound,
  sameChatTarget,
  type BoardChatTarget,
  type BoardRound,
} from "./chat-side";
import { followBoardChat, useBoardPlace } from "./place-store";
import { findChatAgentId } from "./ready";

/** The chat side for a waiting chat; null while the host has not named any of its agents. */
export function waitingChatTarget(chat: NeedsYouChat): BoardChatTarget | null {
  const session = useSessionStore.getState().sessions[chat.serverId];
  const agentId = pickAskingAgent(chat, findChatAgentId(session, chat.workspaceId));
  if (!agentId) return null;
  const { key, serverId, workspaceId, projectId, projectName, title } = chat;
  return { key, serverId, workspaceId, agentId, projectId, projectName, title };
}

/** The round's two sides as the board shows them, and the bookkeeping that keeps the chat side on the chat in focus. */
export function useBoardRound(
  chats: readonly NeedsYouChat[],
  /** The wide board always shows a chat, and runs its commands beside it. */
  wide: boolean,
): BoardRound & {
  /** Nothing waits and no chat is open: the big area shows its clock. */
  idle: boolean;
} {
  const focusKey = useBoardPlace((state) => state.focusKey);
  const open = useBoardPlace((state) => state.chatOpen) || wide;
  const shown = useBoardPlace((state) => state.chatShown);
  // `chats` is rebuilt on every session change, so a chat's agents are read fresh each time.
  const resolved = useMemo(
    () => resolveBoardRound({ chats, focusKey, open, shown, targetOf: waitingChatTarget }),
    [chats, focusKey, open, shown],
  );
  const { side, held } = resolved;
  // The lists, logs and runs take the whole big area; Close brings the chat side back.
  const showsRound = useBoardPlace(
    ({ view }) => view.kind === "round" || (wide && view.kind === "todo"),
  );
  useEffect(() => {
    if (side && !held && !sameChatTarget(side, useBoardPlace.getState().chatShown)) {
      followBoardChat(side);
    }
  }, [held, side]);
  // One object per chat shown, so a session change does not re-render the chat side.
  const lastSide = useRef<BoardChatTarget | null>(null);
  if (!sameChatTarget(lastSide.current, side)) lastSide.current = side;
  const stableSide = lastSide.current;
  return useMemo(
    () => ({
      ...resolved,
      side: showsRound ? stableSide : null,
      idle: showsRound && !stableSide && !resolved.queue.focus,
    }),
    [resolved, showsRound, stableSide],
  );
}
