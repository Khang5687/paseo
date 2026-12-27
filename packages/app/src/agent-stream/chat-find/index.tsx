import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { EdgeFade } from "@/components/ui/edge-fade";
import { useArtBehindContent } from "@/skins/apply-surfaces";
import { FindBarRoomProvider } from "../match-placement";
import { ChatFindBar, useChatFindRequests } from "./bar";
import { createHostFindOperations } from "./host-operations";
import { useLandedMark } from "./landing";
import { ChatFindModel } from "./model";
import { useChatFindShortcut } from "./shortcut";
import type { ChatFindExpansionProps, ChatFindMark, ChatFindProps } from "./types";
import { createNativeFindViewport } from "./viewport";

interface Landed {
  messageId: string | null;
  mark: ChatFindMark | null;
}
const NOTHING_LANDED: Landed = { messageId: null, mark: null };
const LandedMessage = createContext<Landed>(NOTHING_LANDED);

/** The bar's height until it is measured; it grows with the text size and its error line. */
const BAR_HEIGHT = 60;
/** Between a message and the bar under it. */
const BAR_GAP = 8;
/** How far the cover reaches behind the message box, or a line of letters shows on its edge. */
const COVER_OVERLAP = 2;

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
  onLeaveForMatch,
  bottomInset,
  children,
}: ChatFindProps) {
  const latest = { items, viewportRef, revealLoadedMessage, visibleMessageIds, onLeaveForMatch };
  const bindings = useRef(latest);
  bindings.current = latest;
  const active = useRetainedPanelActive();
  const model = useMemo(
    () =>
      new ChatFindModel({
        ...createHostFindOperations(serverId, agentId),
        ...createNativeFindViewport(() => bindings.current),
        leaveForMatch: () => bindings.current.onLeaveForMatch(),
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
  useChatFindShortcut({ model, widget, active });
  const [barHeight, setBarHeight] = useState(BAR_HEIGHT);
  const measureBar = useCallback(
    (event: LayoutChangeEvent) => setBarHeight(event.nativeEvent.layout.height),
    [],
  );
  // Android would hand the focus of a removed field, and its keyboard, to the message box.
  const close = useCallback(() => {
    widget.current?.blur();
    model.close();
  }, [model, widget]);
  const barStyle = useMemo(() => [styles.bar, { bottom: bottomInset }], [bottomInset]);
  // The chat fades out over the gap above the bar and stays covered down to the message box.
  const coverHeight = bottomInset + barHeight + BAR_GAP;
  const coverStyle = useMemo(
    () => [styles.cover, { height: coverHeight + COVER_OVERLAP }],
    [coverHeight],
  );
  // Over background art the cover would be a patch on the picture, so the chat is cut off above the
  // bar instead. The list keeps its size.
  const hasArtBehind = useArtBehindContent();
  const clippedBottom = state.open && hasArtBehind ? coverHeight : 0;
  const clip = useMemo(
    () =>
      clippedBottom > 0
        ? {
            outer: [styles.chat, { marginBottom: clippedBottom, overflow: "hidden" as const }],
            inner: [styles.chat, { marginBottom: -clippedBottom }],
          }
        : { outer: styles.chat, inner: styles.chat },
    [clippedBottom],
  );
  const opacity = useLandedMark({ model, state, serverId, agentId, active });
  const messageId = state.selectedItemId;
  const { query, anyAccent } = state;
  const landed = useMemo<Landed>(
    () => ({
      messageId,
      mark: messageId && opacity > 0 ? { text: query, anyAccent, opacity } : null,
    }),
    [messageId, opacity, query, anyAccent],
  );
  return (
    <>
      <FindBarRoomProvider value={state.open ? coverHeight : 0}>
        {/* Always a native view, so the chat is not moved into it when it starts to clip. */}
        <View style={clip.outer} collapsable={false} testID="chat-find-chat">
          <View style={clip.inner}>
            <LandedMessage.Provider value={landed}>{children}</LandedMessage.Provider>
          </View>
        </View>
      </FindBarRoomProvider>
      {state.open && !hasArtBehind ? (
        <EdgeFade
          edge="bottom"
          solidFraction={1 - BAR_GAP / (coverHeight + COVER_OVERLAP)}
          backdrop="surface0"
          style={coverStyle}
          testID="chat-find-cover"
        />
      ) : null}
      {state.open ? (
        <View style={barStyle} onLayout={measureBar} testID="chat-find-bar">
          <ChatFindBar
            serverId={serverId}
            agentId={agentId}
            model={model}
            state={state}
            widget={widget}
            onNext={model.next}
            onPrevious={model.previous}
            onClose={close}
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
  chat: { flex: 1, minHeight: 0 },
  cover: { position: "absolute", right: 0, bottom: -COVER_OVERLAP, left: 0, zIndex: 10 },
  bar: {
    position: "absolute",
    right: theme.spacing[3],
    left: theme.spacing[3],
    zIndex: 10,
    alignItems: "center",
  },
}));
