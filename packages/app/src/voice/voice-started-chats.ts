import { create } from "zustand";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";

/**
 * A chat the new-chat screen's Voice mode disc made, while it may still be empty. The mark lives
 * in the app, not on the host: "left the chat" is something only the app sees (which chat is on
 * screen), and the host already tells the app whether the chat has any message. A mark dies with
 * the app, which at worst leaves one empty chat behind, never archives a wrong one.
 */
export interface VoiceStartedChat {
  serverId: string;
  agentId: string;
  /** The workspace the tap made for this chat, archived with it. Null when it reused one. */
  workspaceId: string | null;
  /** Shown or in voice at least once. Until then the chat has not been opened, so not left. */
  seen: boolean;
}

interface VoiceStartedChatsState {
  chats: Record<string, VoiceStartedChat>;
  add: (chat: Omit<VoiceStartedChat, "seen">) => void;
  markSeen: (serverId: string, agentId: string) => void;
  remove: (serverId: string, agentId: string) => void;
}

function chatKey(serverId: string, agentId: string): string {
  return `${serverId}:${agentId}`;
}

export const useVoiceStartedChats = create<VoiceStartedChatsState>((set) => ({
  chats: {},
  add: (chat) =>
    set((state) => ({
      chats: { ...state.chats, [chatKey(chat.serverId, chat.agentId)]: { ...chat, seen: false } },
    })),
  markSeen: (serverId, agentId) =>
    set((state) => {
      const key = chatKey(serverId, agentId);
      const chat = state.chats[key];
      if (!chat || chat.seen) return state;
      return { chats: { ...state.chats, [key]: { ...chat, seen: true } } };
    }),
  remove: (serverId, agentId) =>
    set((state) => {
      const key = chatKey(serverId, agentId);
      if (!state.chats[key]) return state;
      const { [key]: _removed, ...rest } = state.chats;
      return { chats: rest };
    }),
}));

export type VoiceStartedChatVerdict =
  /** Not loaded yet, on screen, in voice, or never opened: look again on the next change. */
  | "wait"
  /** On screen or in voice: it has been opened, so leaving it later counts. */
  | "seen"
  /** It has a message or output, or is gone already: forget it, never archive it. */
  | "keep"
  /** Left while still empty. */
  | "archive";

export function judgeVoiceStartedChat(input: {
  chat: VoiceStartedChat;
  agent: Pick<Agent, "lastUserMessageAt" | "archivedAt" | "pendingPermissions"> | null;
  /** Any row in its loaded timeline: a message, a reply, a tool call, a notice. */
  hasTimelineItems: boolean;
  isShown: boolean;
  isInVoice: boolean;
}): VoiceStartedChatVerdict {
  const { agent } = input;
  if (!agent) return "wait";
  if (agent.archivedAt) return "keep";
  if (agent.lastUserMessageAt !== null || input.hasTimelineItems) return "keep";
  if (agent.pendingPermissions.length > 0) return "keep";
  if (input.isShown || input.isInVoice) return input.chat.seen ? "wait" : "seen";
  return input.chat.seen ? "archive" : "wait";
}

/**
 * Archives the empty chat, and the workspace the tap made for it when nothing else lives there,
 * through the same host archive the sidebar uses (a worktree goes the way an archived worktree
 * always goes).
 */
export async function archiveVoiceStartedChat(chat: VoiceStartedChat): Promise<void> {
  const session = useSessionStore.getState().sessions[chat.serverId];
  const client = session?.client;
  if (!client) return;
  const sharesWorkspace =
    chat.workspaceId !== null &&
    [...session.agents.values()].some(
      (agent) =>
        agent.workspaceId === chat.workspaceId && agent.id !== chat.agentId && !agent.archivedAt,
    );
  if (chat.workspaceId && !sharesWorkspace) {
    const result = await client.archiveWorkspace(chat.workspaceId);
    if (!result.error) return;
    console.warn("[VoiceStartedChat] Workspace archive failed, archiving the chat only", {
      workspaceId: chat.workspaceId,
      error: result.error,
    });
  }
  await client.archiveAgent(chat.agentId);
}

/**
 * After the Voice mode disc made a chat: remember it until it has words in it, and start voice
 * there when the screen moved to it. A chat made after the user already left the new-chat screen
 * was never opened, so it is archived at once.
 */
export function startVoiceInNewChat(input: {
  serverId: string;
  agentId: string;
  workspaceId: string | null;
  opened: boolean;
  startVoice: (serverId: string, agentId: string) => Promise<void>;
  onError: (error: unknown) => void;
}): void {
  const chat = { serverId: input.serverId, agentId: input.agentId, workspaceId: input.workspaceId };
  if (!input.opened) {
    void archiveVoiceStartedChat({ ...chat, seen: true }).catch(input.onError);
    return;
  }
  useVoiceStartedChats.getState().add(chat);
  void input.startVoice(input.serverId, input.agentId).catch(input.onError);
}
