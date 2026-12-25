import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { installHighlightRules } from "@/styles/highlight-marks.web";
import { ChatFindBar, useChatFindRequests } from "./bar";
import { createHostFindOperations } from "./host-operations";
import { ChatFindModel } from "./model";
import { ChatFindOpenProvider } from "./open.web";
import { useChatFindShortcut } from "./shortcut";
import { createFindViewport } from "./viewport.web";
import type { ChatFindProps, ChatFindExpansionProps } from "./types";
import { useLandedMatch } from "./landing.web";

const SelectedMessage = createContext<string | null>(null);
const Search = createContext<((query: string) => void) | null>(null);
const WIDGET_DATASET = { chatFindWidget: "true" };
const ROOT_STYLE = {
  display: "flex",
  flex: 1,
  minHeight: 0,
  position: "relative",
  outline: "none",
} as const;
const HIGHLIGHT_NAME = "paseo-chat-find-match";

/**
 * The message chat find has landed on, for surfaces that must keep it addressable:
 * the row that lifts its render cap, and the web virtualizer that has to mount every
 * block row of it so the whole message can be counted and highlighted.
 */
export function useChatFindSelectedMessageId(): string | null {
  return useContext(SelectedMessage);
}

/**
 * Opens chat find on a query, for a jump to text whose message is not loaded: the host search
 * locates it in the whole history and find loads and reveals it.
 */
export function useChatFindSearch(): ((query: string) => void) | null {
  return useContext(Search);
}

// Web marks a landed match with a CSS highlight, so no message draws a mark itself.
export function ChatFindExpansion({ messageId, children }: ChatFindExpansionProps) {
  return children(useChatFindSelectedMessageId() === messageId, null);
}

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
  const root = useRef<HTMLDivElement>(null);
  const bindings = useRef({ viewportRef, revealLoadedMessage, visibleMessageIds });
  bindings.current = { viewportRef, revealLoadedMessage, visibleMessageIds };
  useInsertionEffect(() => {
    const { backgroundColor, color } = styles.highlight;
    installHighlightRules(
      HIGHLIGHT_NAME,
      `::highlight(${HIGHLIGHT_NAME}) { background-color: ${backgroundColor}; color: ${color}; }`,
    );
  }, []);
  const active = useRetainedPanelActive();
  const model = useMemo(
    () =>
      new ChatFindModel({
        ...createHostFindOperations(serverId, agentId),
        ...createFindViewport({
          getBindings: () => bindings.current,
          getRoot: () => root.current,
          highlightName: HIGHLIGHT_NAME,
        }),
      }),
    [agentId, serverId],
  );
  const state = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  const search = useCallback(
    (query: string) => {
      model.open();
      model.setQuery(query);
    },
    [model],
  );
  useEffect(() => {
    model.updateHistory(epoch, items, rewindSeq);
  }, [model, epoch, items, rewindSeq]);
  useEffect(() => () => model.close(), [model]);
  const widget = useChatFindRequests({ model, serverId, agentId, active });
  useChatFindShortcut({ model, widget, active });
  const fadeStyle = useRef<HTMLStyleElement>(null);
  useLandedMatch({
    model,
    state,
    serverId,
    agentId,
    active,
    highlightName: HIGHLIGHT_NAME,
    color: styles.highlight.backgroundColor,
    fadeStyle,
  });
  useEffect(() => {
    if (!active) model.close();
  }, [active, model]);
  const close = useCallback(() => {
    model.close();
    viewportRef.current?.focus?.();
  }, [model, viewportRef]);
  return (
    <div ref={root} tabIndex={-1} style={ROOT_STYLE}>
      {/* A search result's landed match fades out through this one; it stays empty otherwise. */}
      <style ref={fadeStyle} />
      <Search.Provider value={search}>
        <SelectedMessage.Provider value={state.selectedItemId}>
          <ChatFindOpenProvider value={state.open}>{children}</ChatFindOpenProvider>
        </SelectedMessage.Provider>
      </Search.Provider>
      {state.open && (
        <View style={styles.overlay} dataSet={WIDGET_DATASET}>
          <ChatFindBar
            model={model}
            state={state}
            widget={widget}
            onNext={model.next}
            onPrevious={model.previous}
            onClose={close}
          />
        </View>
      )}
    </div>
  );
}
const styles = StyleSheet.create((theme) => ({
  overlay: {
    position: "absolute",
    top: theme.spacing[2],
    right: theme.spacing[3],
    zIndex: 10,
    maxWidth: "100%",
  },
  highlight: { backgroundColor: theme.colors.statusWarning, color: theme.colors.surface0 },
}));
