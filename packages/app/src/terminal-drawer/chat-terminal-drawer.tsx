import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SplitResizeHandle } from "@/components/resize-handle";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useActionHandler, useActionRegistry } from "@/actions";
import { readHostRuns } from "@/code-run/host-runs";
import { codeRunChatKey } from "@/code-run/run-key";
import { setHostRuns } from "@/code-run/store";
import { useKeyedState } from "@/hooks/use-keyed-state";
import { blurFocusedTextInput } from "@/keyboard";
import { usePaneContext, usePaneFocus } from "@/panels/pane-context";
import { DrawerContent } from "./drawer-content";
import { clampDesktopDrawerHeight, resolveDrawerToggle } from "./model";
import { PhoneTerminalDrawer } from "./phone-drawer";
import { useTerminalDrawerStore } from "./store";
import { useChatTerminalDrawer, type ChatTerminalDrawer } from "./use-chat-terminal-drawer";
import { useKeyboardOpen } from "./use-keyboard-open";

/**
 * Wraps a chat with its terminal drawer: docked under the chat on desktop, a bottom sheet on a
 * phone. A draft, a side pane, or a host that cannot tie a terminal to a chat gets the chat
 * alone, inside the same views, so the chat stays mounted when a draft becomes an agent.
 */
export function ChatTerminalDrawerHost({
  agentId,
  children,
}: {
  agentId: string | undefined;
  children: ReactNode;
}) {
  const { workspace, host } = usePaneContext();
  const drawer = useChatTerminalDrawer({
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
    agentId: agentId ?? "",
  });
  const enabled = Boolean(agentId) && host === "main" && drawer.chat.supported;
  const { terminals } = drawer.chat;
  // The chat's Run cards find runs other devices started in this list.
  useEffect(() => {
    if (!agentId) return;
    const chatKey = codeRunChatKey(workspace.serverId, agentId);
    setHostRuns(chatKey, readHostRuns(terminals, workspace.workspaceId));
    return () => setHostRuns(chatKey, null);
  }, [agentId, terminals, workspace.serverId, workspace.workspaceId]);
  return (
    <DrawerLayout drawer={drawer} enabled={enabled}>
      {children}
    </DrawerLayout>
  );
}

function DrawerLayout({
  drawer,
  enabled,
  children,
}: {
  drawer: ChatTerminalDrawer;
  enabled: boolean;
  children: ReactNode;
}) {
  const compact = useIsCompactFormFactor();
  const { isInteractive } = usePaneFocus();
  const actions = useActionRegistry();
  const { show, hide, view, key } = drawer;
  const [focused, setFocused] = useKeyedState(key, false);
  const focusedRef = useRef(false);
  focusedRef.current = focused;
  const open = enabled && view.open;

  // A focus request (the header toggle, a new tab) hands the terminal focus once it shows.
  const focusRequest = useTerminalDrawerStore((state) => state.focusRequests[key] ?? 0);
  // One layout shows many chats in turn, so coming back to a chat does not repeat its last request.
  const handledRequests = useRef(new Map<string, number>());
  useEffect(() => {
    if (focusRequest <= (handledRequests.current.get(key) ?? 0)) return;
    handledRequests.current.set(key, focusRequest);
    setFocused(true);
  }, [focusRequest, key, setFocused]);
  useEffect(() => {
    if (!open) setFocused(false);
  }, [open, setFocused]);

  const handleToggle = useCallback(() => {
    const step = resolveDrawerToggle({ open, focused: focusedRef.current });
    if (step === "close") {
      hide();
      actions.dispatch("paseo/message-input.focus");
      return;
    }
    // A terminal waits while a text has the keyboard, so one that shows by itself (a chat or a tab
    // that opens) never takes his words. Here he asked for the terminal, so the text lets go.
    blurFocusedTextInput();
    if (step === "open") show();
    else setFocused(true);
  }, [actions, hide, open, setFocused, show]);

  useActionHandler("paseo/workspace.terminal.drawer.toggle", handleToggle, {
    enabled: enabled && isInteractive,
  });

  const handleDrawerFocus = useCallback(() => setFocused(true), [setFocused]);
  const handleDrawerBlur = useCallback(() => setFocused(false), [setFocused]);

  if (compact) {
    return (
      <PhoneTerminalDrawer
        drawer={drawer}
        open={open}
        focused={focused}
        onDrawerTouch={handleDrawerFocus}
        onChatTouch={handleDrawerBlur}
      >
        {children}
      </PhoneTerminalDrawer>
    );
  }
  return (
    <DesktopTerminalDrawer
      drawer={drawer}
      open={open}
      focused={focused}
      onFocusIn={handleDrawerFocus}
      onFocusOut={handleDrawerBlur}
    >
      {children}
    </DesktopTerminalDrawer>
  );
}

function DesktopTerminalDrawer({
  drawer,
  open,
  focused,
  onFocusIn,
  onFocusOut,
  children,
}: {
  drawer: ChatTerminalDrawer;
  open: boolean;
  focused: boolean;
  onFocusIn: () => void;
  onFocusOut: () => void;
  children: ReactNode;
}) {
  const desktopHeight = useTerminalDrawerStore((state) => state.desktopHeight);
  const setDesktopHeight = useTerminalDrawerStore((state) => state.setDesktopHeight);
  const [containerHeight, setContainerHeight] = useState(0);
  const [previewHeight, setPreviewHeight] = useState<number | null>(null);
  // The soft keyboard leaves no room for the chat and the terminal both, so the terminal he types
  // in takes it all. The split comes back when the keyboard goes; see `resolveShownPhoneDrawerSnap`.
  const keyboardOpen = useKeyboardOpen();
  const fillsPane = drawer.view.maximized || (keyboardOpen && focused);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setContainerHeight(event.nativeEvent.layout.height);
  }, []);
  const height = clampDesktopDrawerHeight(previewHeight ?? desktopHeight, containerHeight);
  const sizes = useMemo(() => {
    const drawerShare = containerHeight > 0 ? height / containerHeight : 0.5;
    return [1 - drawerShare, drawerShare];
  }, [containerHeight, height]);

  const toHeight = useCallback(
    (nextSizes: number[]) =>
      clampDesktopDrawerHeight((nextSizes[1] ?? 0) * containerHeight, containerHeight),
    [containerHeight],
  );
  const handlePreview = useCallback(
    (_groupId: string, nextSizes: number[]) => setPreviewHeight(toHeight(nextSizes)),
    [toHeight],
  );
  const readContainerHeight = useCallback(() => containerHeight, [containerHeight]);

  const handleResize = useCallback(
    (_groupId: string, nextSizes: number[]) => {
      setDesktopHeight(toHeight(nextSizes));
      setPreviewHeight(null);
    },
    [setDesktopHeight, toHeight],
  );

  return (
    <View style={styles.root} onLayout={handleLayout}>
      <View style={styles.chat} onTouchStart={onFocusOut}>
        {children}
      </View>
      {open && !fillsPane ? (
        <SplitResizeHandle
          direction="vertical"
          groupId="terminal-drawer"
          index={0}
          sizes={sizes}
          readContainerSize={readContainerHeight}
          onResizeSplit={handleResize}
          onPreviewResizeSplit={handlePreview}
          testID="terminal-drawer-resize"
        />
      ) : null}
      {open ? (
        <View
          style={fillsPane ? styles.desktopDrawerMaximized : [styles.desktopDrawer, { height }]}
          onTouchStart={onFocusIn}
          onFocus={onFocusIn}
          onBlur={onFocusOut}
          testID="terminal-drawer"
        >
          <DrawerContent drawer={drawer} focused={focused} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
  },
  chat: {
    flex: 1,
    minHeight: 0,
  },
  desktopDrawer: {
    flexShrink: 0,
    backgroundColor: theme.colors.surface0,
  },
  desktopDrawerMaximized: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: theme.colors.surface0,
  },
}));
