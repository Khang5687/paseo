import { useCallback, useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useShowOpenRow } from "@/components/sidebar/sidebar-list-scroll";
import { useIsSidebarRowSelected } from "@/components/sidebar/workspaces/model";
import { useChatListOpened } from "@/hooks/use-chat-list-opened";

/**
 * Sits in every sidebar row and, in the open chat's, brings the row on the screen. A tap in the
 * list opens a row he already sees, so only a start, a link, a search or a jump key moves it.
 */
export function OpenRowAnchor({ workspaceKey }: { workspaceKey: string }) {
  const showOpenRow = useShowOpenRow();
  return showOpenRow ? <AnchorWhenOpen workspaceKey={workspaceKey} /> : null;
}

function AnchorWhenOpen({ workspaceKey }: { workspaceKey: string }) {
  return useIsSidebarRowSelected(workspaceKey) ? <Anchor workspaceKey={workspaceKey} /> : null;
}

function Anchor({ workspaceKey }: { workspaceKey: string }) {
  const showOpenRow = useShowOpenRow();
  const ref = useRef<View>(null);
  const show = useCallback(() => {
    if (ref.current) showOpenRow?.(workspaceKey, ref.current);
  }, [showOpenRow, workspaceKey]);
  const isListOpen = useChatListOpened(show);
  // A closed list waits until it opens: building the rows around this one would slow the chat.
  useEffect(() => {
    if (isListOpen()) show();
  }, [isListOpen, show]);
  return <View ref={ref} style={styles.anchor} pointerEvents="none" collapsable={false} />;
}

const styles = StyleSheet.create({
  anchor: { ...StyleSheet.absoluteFill },
});
