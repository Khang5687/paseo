import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { planTimelinePromptJump } from "@/timeline/timeline-sync-plan";
import { useLandedMark } from "./landing";
import { ChatFindModel } from "./model";
import type { ChatFindExpansionProps, ChatFindMark, ChatFindProps } from "./types";
import { createNativeFindViewport } from "./viewport";

interface Landed {
  messageId: string | null;
  mark: ChatFindMark | null;
}
const NOTHING_LANDED: Landed = { messageId: null, mark: null };
const LandedMessage = createContext<Landed>(NOTHING_LANDED);

/**
 * Native has no find bar. Chat find here only lands a search result's jump: it loads and scrolls
 * to the matched message, and the message marks the words until the mark fades.
 */
export function ChatFind({
  agentId,
  serverId,
  epoch,
  rewindSeq,
  items,
  viewportRef,
  revealLoadedMessage,
  visibleMessageIds,
  children,
}: ChatFindProps) {
  const bindings = useRef({ viewportRef, revealLoadedMessage, visibleMessageIds });
  bindings.current = { viewportRef, revealLoadedMessage, visibleMessageIds };
  const active = useRetainedPanelActive();
  const model = useMemo(
    () =>
      new ChatFindModel({
        search(query, cursor) {
          const client = getHostRuntimeStore().getClient(serverId);
          if (!client) return Promise.reject(new Error("Host disconnected"));
          return client.searchAgentTimeline({ agentId, query, cursor });
        },
        load(targetEpoch, seq) {
          return getHostRuntimeStore().fetchAgentTimeline(
            serverId,
            agentId,
            planTimelinePromptJump({ epoch: targetEpoch, seq }),
          );
        },
        ...createNativeFindViewport(() => bindings.current),
      }),
    [agentId, serverId],
  );
  const state = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  useEffect(() => {
    model.updateHistory(epoch, items, rewindSeq);
  }, [model, epoch, items, rewindSeq]);
  useEffect(() => () => model.close(), [model]);
  useEffect(() => {
    if (!active) model.close();
  }, [active, model]);
  const opacity = useLandedMark({ model, state, serverId, agentId, active });
  const messageId = state.selectedItemId;
  const query = state.query;
  const landed = useMemo<Landed>(
    () => ({
      messageId,
      mark: messageId && opacity > 0 ? { text: query, opacity } : null,
    }),
    [messageId, opacity, query],
  );
  return <LandedMessage.Provider value={landed}>{children}</LandedMessage.Provider>;
}

export function ChatFindExpansion({ messageId, children }: ChatFindExpansionProps) {
  const landed = useContext(LandedMessage);
  const selected = landed.messageId === messageId;
  return children(selected, selected ? landed.mark : null);
}

/** The message a search result landed on, so its row lifts its render cap. */
export function useChatFindSelectedMessageId(): string | null {
  return useContext(LandedMessage).messageId;
}

/** Native has no chat find to search with. */
export function useChatFindSearch(): ((query: string) => void) | null {
  return null;
}
