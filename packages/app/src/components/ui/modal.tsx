import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Modal as NativeModal,
  Platform,
  useWindowDimensions,
  StyleSheet,
  View,
  type ModalProps as NativeModalProps,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { ModalWarmTint } from "@/appearance/warm-tint/layer";
import { useDismissibleOverlay } from "@/components/ui/overlay-dismissal";
import { isNative } from "@/constants/platform";
import { OverlayRootProvider } from "@/lib/overlay-root";

// React Native defaults iPhone modals to portrait even when the app supports rotation.
const orientations: NonNullable<NativeModalProps["supportedOrientations"]> = [
  "portrait",
  "portrait-upside-down",
  "landscape-left",
  "landscape-right",
];

type ModalProps = Omit<NativeModalProps, "onRequestClose"> & {
  /** Back, Escape, and a composer taking focus all close the modal through this. */
  onRequestClose?: () => void;
};

function noClose() {}

export function Modal({ children, ...props }: ModalProps) {
  const { visible = true, onRequestClose, onShow, style } = props;
  useDismissibleOverlay(visible && onRequestClose !== undefined, onRequestClose ?? noClose);
  const windowFrame = useAndroidWindowFrame();
  const containerStyle = useMemo(() => [windowFrame, style], [windowFrame, style]);
  const tintShownRef = useRef<(() => void) | null>(null);
  const handleShow = useCallback<NonNullable<NativeModalProps["onShow"]>>(
    (event) => {
      tintShownRef.current?.();
      onShow?.(event);
    },
    [onShow],
  );
  return (
    <NativeModal
      supportedOrientations={orientations}
      {...props}
      onShow={handleShow}
      style={containerStyle}
    >
      {isNative ? (
        <GestureHandlerRootView style={styles.gestureRoot}>
          {children}
          <ModalWarmTint shownRef={tintShownRef} />
        </GestureHandlerRootView>
      ) : (
        <WebModalBody>{children}</WebModalBody>
      )}
    </NativeModal>
  );
}

/**
 * React Native Web traps focus inside the modal's DOM. Menus opened in it portal to a root inside
 * that DOM, painted over the content, so the trap leaves their focus alone (`lib/overlay-root.ts`).
 */
function WebModalBody({ children }: { children: ReactNode }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  // React Native Web hands a View's ref over as its DOM element.
  const attachRoot = useCallback((node: View | null) => {
    setRoot(node as unknown as HTMLElement | null);
  }, []);
  return (
    <OverlayRootProvider root={root}>
      {children}
      <View ref={attachRoot} pointerEvents="box-none" style={styles.webOverlayRoot} />
    </OverlayRootProvider>
  );
}

// A native modal is a separate window above the app's gesture root. Its content gets its own, so
// gestures recognize there and gesture detectors (a horizontal ScrollView) can mount.
const styles = StyleSheet.create({
  gestureRoot: { flex: 1 },
  webOverlayRoot: StyleSheet.absoluteFill,
});

/**
 * On Android, React Native lays out a modal's first frames at the screen size minus the status and
 * navigation bars, then grows it to the full window once the dialog reports its size. The app draws
 * edge-to-edge, so the dialog always covers the whole window: size the content to the window from
 * the first frame, or a full-screen backdrop stops short of the bottom and then snaps down.
 */
function useAndroidWindowFrame() {
  const { width, height } = useWindowDimensions();
  return useMemo(
    () => (Platform.OS === "android" ? { flex: 0, width, height } : null),
    [width, height],
  );
}
