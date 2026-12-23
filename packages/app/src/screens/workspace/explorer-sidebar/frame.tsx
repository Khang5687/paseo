import { shouldMountExplorerContent } from "@/mobile-panels/model";
import { WarmDiffCanvas } from "@/git/diff-document/warm-canvas";
import { warmDiffText } from "@/git/diff-document/warm";
import { isNative } from "@/constants/platform";
import { usePanelStore } from "@/stores/panel-store";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  FileExplorerCloseGestureContext,
  useCloseFileExplorerGesture,
} from "@/mobile-panels/gestures";
import { useIsMobilePanelActive } from "@/mobile-panels/provider";
import { MobilePanelOverlay } from "@/mobile-panels/presentation";
import { useFoldedRailShown } from "@/changed-file-reader/shell";
import { RetainedPanel, RetainedPanelActivity } from "@/components/retained-panel";
import { PROJECT_RAIL_WIDTH } from "@/components/sidebar/project-strip-model";
import { useTrailingRegionLayout } from "@/shell-layout/provider";
import { ResizableDockFrame } from "@/shell-layout/resizable-dock-frame";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { useExplorerGeometry } from "./geometry";
import type { ExplorerFrameProps } from "./frame-props";

function ExplorerFrameBase({
  children,
  reader,
  surfaceColor,
  isWorkspaceActive,
  persistenceKey,
}: ExplorerFrameProps) {
  const trailing = useTrailingRegionLayout();
  const containerWidth = trailing.containerWidth;
  const overlay = trailing.placement === "overlay";
  const dockOpen = trailing.placement === "dock";
  const settledOpen = useIsMobilePanelActive("file-explorer");
  const requested = usePanelStore((state) => state.mobilePanel.target === "file-explorer");
  const [previewReady, setPreviewReady] = useState(false);
  useEffect(() => {
    if (!isNative || !overlay || previewReady) return;
    const task = requestIdleCallback(() => {
      setPreviewReady(true);
      warmDiffText();
    });
    return () => cancelIdleCallback(task);
  }, [overlay, previewReady]);
  const active = isWorkspaceActive && (overlay ? settledOpen : dockOpen);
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
  const geometry = useExplorerGeometry({
    width: resolvedWidth,
    minWidth: trailing.minWidth,
    containerWidth,
    insets: trailing.insets,
    overlay,
    resizeEnabled,
    onResize,
  });
  return (
    <RetainedPanelActivity active={active}>
      {previewReady ? <WarmDiffCanvas /> : null}
      <FileExplorerCloseGestureContext value={gestureRef}>
        <MobilePanelOverlay
          panel="file-explorer"
          closeGesture={gesture}
          presentation={overlay ? "overlay" : "dock"}
          dockVisible={dockOpen}
          panelStyle={[{ backgroundColor: surfaceColor }, geometry.panelStyle]}
        >
          <ResizableDockFrame
            width={geometry.dockWidth}
            docked={!overlay}
            dragging={geometry.dragging}
            dragWidth={geometry.dragWidth}
          >
            <View style={styles.content}>
              {resizeEnabled ? geometry.resizeHandle : null}
              <RetainedPanel active={!reader}>
                {shouldMountExplorerContent({
                  defer: isNative && overlay,
                  requested,
                  previewReady,
                }) && children}
              </RetainedPanel>
              {reader}
            </View>
          </ResizableDockFrame>
        </MobilePanelOverlay>
      </FileExplorerCloseGestureContext>
    </RetainedPanelActivity>
  );
}
export const ExplorerFrame = withUnistyles(ExplorerFrameBase, (theme) => ({
  surfaceColor: theme.colors.surfaceSidebar,
}));
const styles = StyleSheet.create({
  content: { flex: 1, minHeight: 0 },
});
