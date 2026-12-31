import { shouldMountExplorerContent } from "@/mobile-panels/model";
import { isNative } from "@/constants/platform";
import { usePanelStore } from "@/stores/panel-store";
import { useCallback, useMemo, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  FileExplorerCloseGestureContext,
  useCloseFileExplorerGesture,
} from "@/mobile-panels/gestures";
import { useIsMobilePanelActive, useIsMobilePanelOpening } from "@/mobile-panels/provider";
import { MobilePanelOverlay } from "@/mobile-panels/presentation";
import { useFoldedRailShown } from "@/changed-file-reader/shell";
import {
  resolveTrailingSidebarSurface,
  SidebarSurfaceProvider,
} from "@/components/sidebar-surface";
import { RetainedPanel, RetainedPanelActivity } from "@/components/retained-panel";
import { PROJECT_RAIL_WIDTH } from "@/components/sidebar/project-strip-model";
import { resolveExplorerSidebarWidth } from "@/components/explorer-sidebar-layout";
import { useEdgeResize } from "@/components/resize-handle";
import { useLatchedBoolean } from "@/hooks/use-latched-boolean";
import { HEADER_TOP_PADDING_MOBILE } from "@/constants/layout";
import { useTrailingRegionLayout } from "@/shell-layout/provider";
import { ResizableDockFrame } from "@/shell-layout/resizable-dock-frame";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { useHasHydratedWorkspaces } from "@/stores/session-store-hooks";
import type { ExplorerFrameProps } from "./frame-props";
import { useOpensNext } from "./use-opens-next";

/** Builds its children the first time they are needed, then keeps them and their state. */
function MountOnFirstUse({ needed, children }: { needed: boolean; children: ReactNode }) {
  return useLatchedBoolean(needed) ? children : null;
}

/** The Explorer, kept as it was while a changed file covers it. */
function ExplorerUnderReader({
  reader,
  persistenceKey,
  needed,
  children,
}: Pick<ExplorerFrameProps, "reader" | "persistenceKey" | "children"> & { needed: boolean }) {
  return (
    <>
      <RetainedPanel active={!reader}>
        <MountOnFirstUse key={persistenceKey} needed={needed}>
          {children}
        </MountOnFirstUse>
      </RetainedPanel>
      {reader}
    </>
  );
}

function ExplorerFrameBase({
  children,
  reader,
  serverId,
  surfaceSidebarColor,
  surface0Color,
  isWorkspaceActive,
  persistenceKey,
}: ExplorerFrameProps) {
  const trailing = useTrailingRegionLayout();
  const containerWidth = trailing.containerWidth;
  const overlay = trailing.placement === "overlay";
  const dockOpen = trailing.placement === "dock";
  const sidebarSurface = resolveTrailingSidebarSurface(trailing);
  const surfaceColor = sidebarSurface === "surface0" ? surface0Color : surfaceSidebarColor;
  const settledOpen = useIsMobilePanelActive("file-explorer");
  const opening = useIsMobilePanelOpening("file-explorer");
  const requested = usePanelStore((state) => state.mobilePanel.target === "file-explorer");
  const active = isWorkspaceActive && (overlay ? settledOpen : dockOpen);
  // A chat drawn from the cache may be gone: nothing is kept ready before the host has listed it.
  const isListedByHost = useHasHydratedWorkspaces(serverId);
  const opensNext = useOpensNext(isNative && overlay && isWorkspaceActive && isListedByHost);
  // A docked Explorer needs content once it is on screen; a changed file covers it. A compact
  // native overlay mounts when requested, when an open swipe starts, or once it is kept ready in a
  // chat he stays in; compact web stays eager.
  const contentNeeded = overlay
    ? opensNext ||
      shouldMountExplorerContent({
        defer: isNative,
        isWorkspaceActive,
        requested,
        opening,
      })
    : active && !reader;
  const resizeEnabled = isWorkspaceActive && dockOpen && !reader;
  const { gesture, gestureRef } = useCloseFileExplorerGesture(isWorkspaceActive && overlay);
  const resize = useWorkspaceLayoutStore((state) => state.resizeExplorerSidebar);
  // While the chat list is folded, the region also carries the project rail at the other edge.
  const railShown = useFoldedRailShown(persistenceKey);
  const resolvedWidth = trailing.width - (railShown ? PROJECT_RAIL_WIDTH : 0);
  const onResize = useCallback(
    (width: number) => {
      if (width === resolvedWidth) return;
      resize(persistenceKey, width);
    },
    [persistenceKey, resize, resolvedWidth],
  );
  const minWidth = trailing.minWidth;
  const clampExplorerWidth = useCallback(
    (requestedWidth: number) => {
      "worklet";
      return resolveExplorerSidebarWidth({ requestedWidth, containerWidth, minWidth });
    },
    [containerWidth, minWidth],
  );
  const explorerResize = useEdgeResize({
    edge: "left",
    width: resolvedWidth,
    enabled: resizeEnabled,
    clampWidth: clampExplorerWidth,
    onResize,
  });
  // Native draws under the system bars. An overlay covers the screen, so the whole panel clears
  // the insets; docked, only the content clears the top one and the divider runs the full height.
  const { insets } = trailing;
  const overlayPadding = useMemo(
    () =>
      isNative && overlay
        ? {
            paddingTop: insets.top + HEADER_TOP_PADDING_MOBILE,
          }
        : null,
    [insets.top, overlay],
  );
  const contentStyle = useMemo(
    () => [styles.content, isNative && !overlay ? { paddingTop: insets.top } : null],
    [insets.top, overlay],
  );
  return (
    <RetainedPanelActivity active={active} opensNext={opensNext}>
      <FileExplorerCloseGestureContext value={gestureRef}>
        <MobilePanelOverlay
          panel="file-explorer"
          closeGesture={gesture}
          presentation={overlay ? "overlay" : "dock"}
          dockVisible={dockOpen}
          panelStyle={[{ backgroundColor: surfaceColor }, overlayPadding]}
        >
          <ResizableDockFrame
            docked={!overlay}
            resize={explorerResize}
            resizeHandleTestID="workspace-explorer-sidebar-resize-handle"
            divider={dockOpen}
          >
            <View style={contentStyle}>
              <SidebarSurfaceProvider surface={sidebarSurface}>
                <ExplorerUnderReader
                  reader={reader}
                  persistenceKey={persistenceKey}
                  needed={contentNeeded}
                >
                  {children}
                </ExplorerUnderReader>
              </SidebarSurfaceProvider>
            </View>
          </ResizableDockFrame>
        </MobilePanelOverlay>
      </FileExplorerCloseGestureContext>
    </RetainedPanelActivity>
  );
}
export const ExplorerFrame = withUnistyles(ExplorerFrameBase, (theme) => ({
  surfaceSidebarColor: theme.colors.surfaceSidebar,
  surface0Color: theme.colors.surface0,
}));
const styles = StyleSheet.create({
  content: { flex: 1, minHeight: 0 },
});
