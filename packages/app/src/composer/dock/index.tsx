export { ComposerDockBackground } from "./internal/background";
export { ComposerFullscreenBody, ComposerFullscreenFooter } from "./internal/fullscreen";
import { ScrollView } from "@/components/ui/scroll-view";
import { useRetainedPanelActive } from "@/components/retained-panel";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import {
  CHAT_GLIMPSE,
  resolveInlineComposerCapacity,
  resolvePinnedCardShare,
} from "./internal/capacity";
import { useFullscreenSlotFrame } from "./internal/fullscreen";
import { useIsCompactFormFactor } from "@/constants/layout";
import { HEADER_INNER_HEIGHT } from "@/constants/layout";

interface ViewportValue {
  height: number | undefined;
  /** Whether a place for pinned cards is mounted, also when no plugin draws one. */
  onCards: (present: boolean) => void;
}

const Viewport = createContext<ViewportValue | null>(null);

interface ComposerDockProps {
  children: [ReactNode, ReactNode, ReactNode?];
  centered?: boolean;
  /** See the native dock: the same mounted composer fills the visible surface. */
  fullscreen?: boolean;
}

export function ComposerDock({
  children: [content, composer, overlay],
  centered = false,
  fullscreen = false,
}: ComposerDockProps) {
  // The fullscreen frame re-measures when the surface's width changes. Inline, nothing reads the
  // width, and holding it would re-render the dock at every step of a sidebar resize, so `width`
  // is null until the dock is fullscreen.
  const [surfaceSize, setSurfaceSize] = useState<{ width: number | null; height: number }>();
  const [hasCards, setHasCards] = useState(false);
  const compact = useIsCompactFormFactor();
  const surfaceRef = useRef<View>(null);
  const panelActive = useRetainedPanelActive();
  const followsWidth = fullscreen && panelActive;
  const fullscreenFrame = useFullscreenSlotFrame(followsWidth, surfaceRef, surfaceSize);
  const constraint = useMemo(
    () =>
      surfaceSize?.height !== undefined
        ? inlineUnistylesStyle({ maxHeight: surfaceSize.height })
        : undefined,
    [surfaceSize?.height],
  );
  const measureViewport = useCallback(
    (event: import("react-native").LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      if (height <= 0) return;
      const followedWidth = followsWidth ? width : null;
      setSurfaceSize((current) =>
        current?.width === followedWidth && current.height === height
          ? current
          : { width: followedWidth, height },
      );
    },
    [followsWidth],
  );
  const body = centered ? (
    <View ref={surfaceRef} style={styles.centered} onLayout={measureViewport}>
      <View style={styles.form}>
        <ScrollView style={styles.setup} keyboardShouldPersistTaps="handled">
          {content}
        </ScrollView>
        <View
          style={
            fullscreen
              ? [styles.fullscreenComposer, fullscreenFrame]
              : [styles.centeredComposer, constraint]
          }
        >
          {composer}
        </View>
        {overlay}
      </View>
    </View>
  ) : (
    <View ref={surfaceRef} style={styles.surface} onLayout={measureViewport}>
      <View style={hasCards && compact ? styles.contentAboveCard : styles.content}>{content}</View>
      <View
        style={
          fullscreen ? [styles.fullscreenComposer, fullscreenFrame] : [styles.composer, constraint]
        }
      >
        {composer}
      </View>
      {overlay}
    </View>
  );
  const viewport = useMemo(
    () => ({ height: surfaceSize?.height, onCards: setHasCards }),
    [surfaceSize?.height],
  );
  return <Viewport.Provider value={viewport}>{body}</Viewport.Provider>;
}

/** Cap the inline editing box below the viewport capacity so tracks above it keep room. */
export function ComposerInputCap({
  fullscreen = false,
  children,
}: {
  fullscreen?: boolean;
  children: ReactNode;
}) {
  const compact = useIsCompactFormFactor();
  const viewportHeight = useContext(Viewport)?.height;
  const cap = useMemo(
    () =>
      !fullscreen && viewportHeight !== undefined
        ? inlineUnistylesStyle({
            maxHeight: resolveInlineComposerCapacity(viewportHeight, compact),
          })
        : undefined,
    [compact, fullscreen, viewportHeight],
  );
  return (
    <View style={fullscreen ? styles.fullscreenFill : [styles.inputCap, cap]}>{children}</View>
  );
}

/** The browser lays the card out around what stands below it, so nothing is measured here. */
export function useMeasureBelowCard(): undefined {
  return undefined;
}

/** Bounds what is pinned above the message box, so its own scroller works and its buttons stay in view. */
export function ComposerCardCap({ children }: { children: ReactNode }) {
  const compact = useIsCompactFormFactor();
  const viewport = useContext(Viewport);
  const viewportHeight = viewport?.height;
  const onCards = viewport?.onCards;
  useLayoutEffect(() => {
    onCards?.(true);
    return () => onCards?.(false);
  }, [onCards]);
  const cap = useMemo(
    () => inlineUnistylesStyle({ maxHeight: resolvePinnedCardShare(viewportHeight, compact) }),
    [compact, viewportHeight],
  );
  return <View style={[styles.cardCap, cap]}>{children}</View>;
}

const styles = StyleSheet.create((theme) => ({
  surface: { flex: 1, overflow: "hidden" },
  content: { flex: 1, justifyContent: "flex-end" },
  // On a phone a tall pinned card shrinks to leave this much of the chat. Where cards can be, not where
  // one is drawn: reading its height here would make the two sizes take turns.
  contentAboveCard: { flex: 1, minHeight: CHAT_GLIMPSE, justifyContent: "flex-end" },
  composer: { width: "100%", flexShrink: 1, paddingBottom: theme.spacing[4] },
  inputCap: { width: "100%", flexShrink: 1 },
  // Gives way long before the message box does when both want more than the slot has.
  cardCap: { width: "100%", flexShrink: 1000, minHeight: 0, overflow: "hidden" },
  fullscreenFill: { flex: 1, minHeight: 0, width: "100%" },
  // Fixed, not absolute: a touch pan that starts inside an overflow-hidden ancestor
  // never reaches the zoomed visual viewport, while a fixed box chains to the viewport
  // directly. React Native Web renders `fixed`; React Native's style type omits it.
  fullscreenComposer: { position: "fixed" as "absolute" },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingBottom: HEADER_INNER_HEIGHT + 24,
  },
  form: { flexShrink: 1, width: "100%", maxWidth: theme.contentMaxWidth },
  centeredComposer: { flexShrink: 0 },
  setup: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
}));
