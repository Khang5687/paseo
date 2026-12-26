import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { Keyboard, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { planTimelinePromptJump } from "@/timeline/timeline-sync-plan";
import { ChatFindBar, useChatFindRequests } from "./bar";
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
 * Native text has no ranges, so each matched message is one stop: find loads and scrolls to it,
 * and the message marks the words, until the mark of a search result's jump fades or find closes.
 *
 * The bar sits at the bottom of the chat, above the message box. The chat rides the keyboard, so
 * a bar at the top would leave the screen while you type in it.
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
  bottomInset,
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
  const widget = useChatFindRequests({ model, serverId, agentId, active });
  // The open keyboard pushes the top of the chat, where a match lands, off the screen. The first
  // step puts it away and shows the match it hid.
  const next = useCallback(() => {
    if (Keyboard.isVisible()) Keyboard.dismiss();
    else model.next();
  }, [model]);
  const previous = useCallback(() => {
    if (Keyboard.isVisible()) Keyboard.dismiss();
    else model.previous();
  }, [model]);
  const barStyle = useMemo(() => [styles.bar, { bottom: bottomInset }], [bottomInset]);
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
  return (
    <>
      <LandedMessage.Provider value={landed}>{children}</LandedMessage.Provider>
      {state.open ? (
        <View style={barStyle} testID="chat-find-bar">
          <ChatFindBar
            model={model}
            state={state}
            widget={widget}
            onNext={next}
            onPrevious={previous}
            onClose={model.close}
          />
        </View>
      ) : null}
    </>
  );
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

/** Only web chat notes search with it, to jump to text whose message is not loaded. */
export function useChatFindSearch(): ((query: string) => void) | null {
  return null;
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    position: "absolute",
    right: theme.spacing[3],
    left: theme.spacing[3],
    zIndex: 10,
    alignItems: "center",
  },
}));
