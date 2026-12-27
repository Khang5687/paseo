import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useVoiceOptional } from "@/contexts/voice-context";
import { useSessionStore, useSessionStreamStore } from "@/stores/session-store";
import {
  archiveVoiceStartedChat,
  judgeVoiceStartedChat,
  useVoiceStartedChats,
  type VoiceStartedChat,
} from "@/voice/voice-started-chats";

const noopSubscribe = () => () => {};

/** Archives each chat the new-chat Voice mode disc made once it is left still empty. */
export function VoiceStartedChatsCleanup() {
  const chats = useVoiceStartedChats((state) => state.chats);
  return (
    <>
      {Object.entries(chats).map(([key, chat]) => (
        <VoiceStartedChatWatcher key={key} chat={chat} />
      ))}
    </>
  );
}

function VoiceStartedChatWatcher({ chat }: { chat: VoiceStartedChat }) {
  const { serverId, agentId } = chat;
  const voice = useVoiceOptional();
  const isInVoice = voice?.isVoiceModeForAgent(serverId, agentId) ?? false;
  const agent = useSessionStore((state) => state.sessions[serverId]?.agents.get(agentId) ?? null);
  const hasTimelineItems = useSessionStreamStore((state) => {
    const session = state.sessions[serverId];
    return (
      (session?.agentStreamTail.get(agentId)?.length ?? 0) > 0 ||
      (session?.agentStreamHead.get(agentId)?.length ?? 0) > 0
    );
  });
  const viewedTimelineSync = useSessionStore(
    (state) => state.sessions[serverId]?.viewedTimelineSync ?? null,
  );
  const isShown = useSyncExternalStore(
    viewedTimelineSync?.subscribe ?? noopSubscribe,
    useCallback(
      () => viewedTimelineSync?.isVisible(agentId) ?? false,
      [agentId, viewedTimelineSync],
    ),
  );

  useEffect(() => {
    const verdict = judgeVoiceStartedChat({ chat, agent, hasTimelineItems, isShown, isInVoice });
    const store = useVoiceStartedChats.getState();
    if (verdict === "seen") store.markSeen(serverId, agentId);
    if (verdict === "keep") store.remove(serverId, agentId);
    if (verdict !== "archive") return;
    store.remove(serverId, agentId);
    void archiveVoiceStartedChat(chat).catch((error) => {
      console.warn("[VoiceStartedChat] Failed to archive the empty chat", error);
    });
  }, [agent, agentId, chat, hasTimelineItems, isInVoice, isShown, serverId]);

  return null;
}
