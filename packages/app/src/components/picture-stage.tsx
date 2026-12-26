import { createContext, useContext, useEffect, useId, useRef, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Portal, PortalHost } from "@gorhom/portal";
import { systemBackPress } from "@/components/ui/isolated-bottom-sheet-modal/back-press";
import { Modal } from "@/components/ui/modal";
import { useDismissKeyboardOnOpen } from "@/components/ui/keyboard-dismiss";
import { useDismissibleOverlay } from "@/components/ui/overlay-dismissal";

const PictureStageContext = createContext<string | null>(null);

/** The stage around this component, or null where a picture covers the window. */
export function usePictureStage(): string | null {
  return useContext(PictureStageContext);
}

/**
 * A region that keeps its pictures to itself: a picture opened inside fills the region instead of
 * the window, so what sits beside it stays in view and in reach. `overlay` draws above the
 * pictures and gets the stage's name.
 */
export function PictureStage({
  children,
  overlay,
}: {
  children: ReactNode;
  overlay?: (stage: string) => ReactNode;
}) {
  const stage = `picture-stage:${useId()}`;
  return (
    <PictureStageContext.Provider value={stage}>
      {children}
      <View pointerEvents="box-none" style={styles.fill}>
        <PortalHost name={stage} />
        {overlay?.(stage)}
      </View>
    </PictureStageContext.Provider>
  );
}

/** What an open picture draws in: the stage around it, or else a modal over the window. */
export function PictureSurface({
  onClose,
  children,
}: {
  onClose: () => void;
  children: ReactNode;
}) {
  const stage = usePictureStage();
  if (!stage) {
    return (
      <Modal transparent animationType="fade" statusBarTranslucent visible onRequestClose={onClose}>
        {children}
      </Modal>
    );
  }
  return (
    <StagedPicture stage={stage} onClose={onClose}>
      {children}
    </StagedPicture>
  );
}

/** Closes on Android's Back while `active`, which a modal would do by itself. */
export function useAndroidBack(active: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  useEffect(() => {
    if (!active) return undefined;
    return systemBackPress.subscribe(() => {
      onBackRef.current();
      return true;
    });
  }, [active]);
}

function StagedPicture({
  stage,
  onClose,
  children,
}: {
  stage: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useDismissibleOverlay(true, onClose);
  useAndroidBack(true, onClose);
  // A modal takes the cursor from the box under it; a picture in a region has to ask.
  useDismissKeyboardOnOpen(true);
  return (
    <Portal hostName={stage}>
      <View style={styles.fill}>{children}</View>
    </Portal>
  );
}

const styles = StyleSheet.create({
  fill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
});
