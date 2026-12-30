import { ComposerDockBackground } from "./internal/background";
export { ComposerDockBackground } from "./internal/background";
export { ComposerFullscreenBody, ComposerFullscreenFooter } from "./internal/fullscreen";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useIsCompactFormFactor } from "@/constants/layout";
import { HEADER_INNER_HEIGHT } from "@/constants/layout";
import { resolveContentMaxWidth, useAppSettings } from "@/hooks/use-settings";
import { useStreamTopOverlayInset } from "@/agent-stream/top-overlay";
import { FADE_OVERHANG } from "@/components/floating-header";
import { KeyboardTranslateView } from "@/keyboard/shift";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { View, type LayoutChangeEvent, type ViewProps, StyleSheet } from "react-native";
import { StyleSheet as ThemedStyleSheet } from "react-native-unistyles";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  useAnimatedReaction,
  type SharedValue,
} from "react-native-reanimated";
import { useKeyboardShift } from "@/keyboard/shift";
import {
  resolveCenteredClearance,
  resolveDockKeyboardTranslation,
  resolveInlineComposerCapacity,
  resolveComposerSlotCapacity,
  resolvePinnedCardCapacity,
  updateComposerCapacity,
  type ComposerCapacity,
} from "./internal/capacity";
import { useKeyboardCover, type KeyboardCover } from "./internal/keyboard-cover";
import { resolveDockBottomPlacement } from "./resting-height";

interface ViewportSizingValue {
  sizing: SharedValue<ComposerCapacity | undefined>;
  /** Whether a pinned card draws anything right now. */
  hasPinnedCard: SharedValue<boolean>;
  /** The height of what stands below the pinned cards, the resting padding aside. */
  belowCard: SharedValue<number>;
  restingPadding: number;
  cover?: KeyboardCover;
}

const ViewportSizing = createContext<ViewportSizingValue | null>(null);

interface ComposerViewportProps extends ViewProps {
  bottomInset?: number;
  keyboardGap?: number;
  restingPadding?: number;
  centered?: boolean;
  fullscreen?: boolean;
  cover?: KeyboardCover;
}

/**
 * Measure the stationary space below the header, outside keyboard translation. The
 * capacity bounds the inline composer, so it keeps the inline measurement while
 * fullscreen hides the screen's chrome; exit then lays out at the inline cap at once.
 */
function ComposerViewport({
  children,
  onLayout,
  bottomInset = 0,
  keyboardGap = 0,
  restingPadding = 0,
  centered = false,
  fullscreen = false,
  cover,
  ...props
}: ComposerViewportProps) {
  const measuredHeight = useSharedValue(0);
  const sizing = useSharedValue<ComposerCapacity | undefined>(undefined);
  const hasPinnedCard = useSharedValue(false);
  const belowCard = useSharedValue(0);
  const viewport = useMemo(
    () => ({ sizing, hasPinnedCard, belowCard, restingPadding, cover }),
    [belowCard, cover, hasPinnedCard, restingPadding, sizing],
  );
  const covered = cover?.roomForCard ?? 0;
  const { layoutShift, bottomInset: safeAreaBottom } = useKeyboardShift();
  useAnimatedReaction(
    () => ({
      height: measuredHeight.value,
      bottomInset,
      safeAreaBottom: safeAreaBottom.value,
      keyboardShift: layoutShift.value,
      keyboardGap,
      centered,
      covered,
    }),
    (geometry) => {
      if (geometry.height <= 0) return;
      sizing.value = updateComposerCapacity(sizing.value, geometry);
    },
    [bottomInset, keyboardGap, centered, covered],
  );
  const measureViewport = useCallback(
    (event: LayoutChangeEvent) => {
      if (!fullscreen) measuredHeight.value = event.nativeEvent.layout.height;
      onLayout?.(event);
    },
    [fullscreen, measuredHeight, onLayout],
  );

  return (
    <View testID="composer-viewport" {...props} onLayout={measureViewport} collapsable={false}>
      <ViewportSizing.Provider value={viewport}>{children}</ViewportSizing.Provider>
    </View>
  );
}

/** Bound the complete composer slot (tracks and input) to the visible viewport capacity. */
function ComposerViewportContent({ style, ...props }: ViewProps) {
  const viewport = useContext(ViewportSizing);
  if (!viewport) throw new Error("ComposerViewportContent requires ComposerViewport");
  const { sizing, hasPinnedCard } = viewport;
  const constraint = useAnimatedStyle(() => ({
    // Only viewport changes and keyboard start/end events trigger layout. Motion
    // stays in KeyboardTranslateView and never changes this constraint per frame.
    // Fullscreen styles override it with a static minHeight instead of feeding the mode
    // in here: Reanimated applies a dependency change frames after the React commit,
    // so the fullscreen slot would paint clamped to the inline cap first.
    maxHeight: resolveComposerSlotCapacity(sizing.value, hasPinnedCard.value),
  }));

  return (
    <Animated.View testID="composer-viewport-content" {...props} style={[style, constraint]} />
  );
}

interface ComposerInputCapProps {
  fullscreen?: boolean;
  children: ReactNode;
}

/**
 * Cap the inline editing box below the dock's viewport capacity so tracks above it
 * (like the queued message list) keep room instead of collapsing when an attachment pill
 * or multi-line draft grows the input.
 */
export function ComposerInputCap({ fullscreen = false, children }: ComposerInputCapProps) {
  const compact = useIsCompactFormFactor();
  const sizing = useContext(ViewportSizing)?.sizing;
  if (!sizing) {
    return (
      <View style={fullscreen ? dockStyles.fullscreenFill : dockStyles.composer}>{children}</View>
    );
  }
  return (
    <ConstrainedComposerInputCap sizing={sizing} compact={compact} fullscreen={fullscreen}>
      {children}
    </ConstrainedComposerInputCap>
  );
}

function ConstrainedComposerInputCap({
  sizing,
  compact,
  fullscreen,
  children,
}: {
  sizing: SharedValue<ComposerCapacity | undefined>;
  compact: boolean;
  fullscreen: boolean;
  children: ReactNode;
}) {
  const constraint = useAnimatedStyle(() => ({
    maxHeight: resolveInlineComposerCapacity(sizing.value?.capacity, compact),
  }));

  return (
    <Animated.View
      style={[fullscreen ? dockStyles.fullscreenSurface : dockStyles.composer, constraint]}
    >
      {children}
    </Animated.View>
  );
}

/** For the view that holds all that stands below the pinned cards. */
export function useBelowCardProps(): Pick<ViewProps, "onLayout" | "onFocus"> {
  const viewport = useContext(ViewportSizing);
  const belowCard = viewport?.belowCard;
  const cover = viewport?.cover;
  return useMemo(
    () => ({
      onLayout: (event) => {
        if (belowCard) belowCard.value = event.nativeEvent.layout.height;
        cover?.measureBelowCard(event);
      },
      onFocus: cover?.onMessageBoxFocus,
    }),
    [belowCard, cover],
  );
}

/** While he speaks into the message box, the keyboard of a card does not cover it. */
export function useKeepMessageBoxInView(speaking: boolean): void {
  const setSpeaking = useContext(ViewportSizing)?.cover?.setSpeaking;
  useEffect(() => {
    if (!speaking || !setSpeaking) return;
    setSpeaking(true);
    return () => setSpeaking(false);
  }, [setSpeaking, speaking]);
}

/** Bounds what is pinned above the message box, so its own scroller works and its buttons stay in view. */
export function ComposerCardCap({ children }: { children: ReactNode }) {
  const viewport = useContext(ViewportSizing);
  if (!viewport) return <View style={dockStyles.cardCap}>{children}</View>;
  return <ConstrainedComposerCardCap viewport={viewport}>{children}</ConstrainedComposerCardCap>;
}

function ConstrainedComposerCardCap({
  viewport: { sizing, hasPinnedCard, belowCard, restingPadding, cover },
  children,
}: {
  viewport: ViewportSizingValue;
  children: ReactNode;
}) {
  // Its name stays clear of a header that lies over the chat. It may reach into the header's fade.
  const topInset = useStreamTopOverlayInset();
  const header = topInset > 0 ? topInset + FADE_OVERHANG / 2 : 0;
  const constraint = useAnimatedStyle(() => ({
    maxHeight: resolvePinnedCardCapacity(
      sizing.value?.available,
      header + restingPadding + belowCard.value,
    ),
  }));
  // A card that returns null leaves this wrapper behind, so only its height tells. The measured view
  // never shrinks: a slot that is still too low for the card would otherwise hide that there is one.
  const measureCard = useCallback(
    (event: LayoutChangeEvent) => {
      hasPinnedCard.value = event.nativeEvent.layout.height > 0;
    },
    [hasPinnedCard],
  );
  useEffect(() => () => void (hasPinnedCard.value = false), [hasPinnedCard]);
  return (
    <View style={dockStyles.cardCap} onFocus={cover?.onCardFocus}>
      <Animated.View style={[dockStyles.card, constraint]} onLayout={measureCard}>
        {children}
      </Animated.View>
    </View>
  );
}

/**
 * The keyboard only needs to move a centered form once it reaches the form's resting bottom.
 * Fullscreen keeps the inline measurements: it does not translate, and re-measuring the
 * fullscreen frame would rebuild the translation from stale keyboard values on enter and
 * correct the form a frame late on exit.
 */
function useCenteredClearance(safeAreaBottom: number, centered: boolean, fullscreen: boolean) {
  const viewportHeightRef = useRef(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [formBottom, setFormBottom] = useState(0);
  const measureViewport = useCallback(
    (event: LayoutChangeEvent) => {
      if (fullscreen) return;
      const nextHeight = event.nativeEvent.layout.height;
      viewportHeightRef.current = nextHeight;
      if (centered) setViewportHeight(nextHeight);
    },
    [centered, fullscreen],
  );
  useEffect(() => {
    if (centered && !fullscreen && viewportHeightRef.current > 0) {
      setViewportHeight(viewportHeightRef.current);
    }
  }, [centered, fullscreen]);
  const measureForm = useCallback(
    (event: LayoutChangeEvent) => {
      if (!centered || fullscreen) return;
      const { y, height } = event.nativeEvent.layout;
      setFormBottom(y + height);
    },
    [centered, fullscreen],
  );
  return {
    value: centered ? resolveCenteredClearance({ viewportHeight, safeAreaBottom, formBottom }) : 0,
    measureViewport,
    measureForm,
  };
}

/**
 * Fullscreen covers the conversation without resizing it. A resized list corrects its
 * scroll position from JS a few frames after the layout, so leaving fullscreen would
 * paint the conversation at a stale offset first.
 */
function useInlineSlotReservation(fullscreen: boolean) {
  // A ref, so measuring the slot never re-renders the dock. It holds still while fullscreen,
  // which is the only time it is drawn.
  const inlineHeight = useRef(0);
  const measureSlot = useCallback(
    (event: LayoutChangeEvent) => {
      if (!fullscreen) inlineHeight.current = event.nativeEvent.layout.height;
    },
    [fullscreen],
  );
  const spacerStyle = useMemo(
    () => (fullscreen ? { height: inlineHeight.current } : null),
    [fullscreen],
  );
  return {
    measureSlot,
    spacer: spacerStyle ? <View style={spacerStyle} /> : null,
  };
}

interface ComposerDockProps {
  children: [ReactNode, ReactNode, ReactNode?];
  centered?: boolean;
  /**
   * Fullscreen is a layout mode of the same mounted composer: the slot fills the
   * stationary viewport over the content and lays out the keyboard itself, so the
   * surface stops translating. The screen that owns the chrome hides it.
   */
  fullscreen?: boolean;
  /** The content has text boxes of its own; the keyboard for one of them covers the composer. */
  coversForContent?: boolean;
  TranslateView?: ComponentType<ComponentProps<typeof KeyboardTranslateView>>;
}

function resolveDockStyles(input: {
  centered: boolean;
  fullscreen: boolean;
  bottomInset: number;
  contentMaxWidth: number | undefined;
  restingPadding: number;
  fullscreenSurface: ViewProps["style"];
}) {
  const { centered, fullscreen, bottomInset, contentMaxWidth, restingPadding, fullscreenSurface } =
    input;
  const centeredInline = centered && !fullscreen;
  const viewport = centeredInline
    ? [dockStyles.centeredViewport, { paddingBottom: bottomInset }]
    : dockStyles.viewport;
  const frame = centeredInline
    ? [dockStyles.centered, { maxWidth: contentMaxWidth }]
    : dockStyles.fullscreenSurface;
  let contentTranslate: ViewProps["style"] = dockStyles.surface;
  if (centered) {
    contentTranslate = fullscreen ? dockStyles.hiddenSetup : dockStyles.setup;
  }
  const contentBox = centered ? dockStyles.setup : dockStyles.content;
  const background = centered
    ? [StyleSheet.absoluteFill, dockStyles.disabledBackground]
    : StyleSheet.absoluteFill;

  let composerTranslate: ViewProps["style"];
  let composerContent: ViewProps["style"];
  let composerSurface: ViewProps["style"];
  if (fullscreen) {
    composerTranslate = centered ? dockStyles.fullscreenSurface : StyleSheet.absoluteFill;
    composerContent = dockStyles.fullscreenSurface;
    composerSurface = fullscreenSurface;
  } else if (centered) {
    composerTranslate = dockStyles.centeredComposer;
    composerContent = dockStyles.centeredComposer;
    composerSurface = dockStyles.centeredComposerSurface;
  } else {
    composerTranslate = dockStyles.composer;
    composerContent = dockStyles.composer;
    composerSurface = [dockStyles.composer, { paddingBottom: restingPadding }];
  }

  return {
    viewport,
    frame,
    contentTranslate,
    contentBox,
    background,
    composerTranslate,
    composerContent,
    composerSurface,
  };
}

/** The stationary viewport, translated surface, and bounded composer are one owner. */
export function ComposerDock({
  children: [content, composer, overlay],
  centered = false,
  fullscreen = false,
  coversForContent = false,
  TranslateView = KeyboardTranslateView,
}: ComposerDockProps) {
  const insets = useSafeAreaInsets();
  const contentMaxWidth = resolveContentMaxWidth(useAppSettings().settings);
  const centeredClearance = useCenteredClearance(insets.bottom, centered, fullscreen);
  const placement = resolveDockBottomPlacement(insets.bottom);
  // Preserve the existing centered form's visual balance on tablets.
  const bottomInset = centered ? HEADER_INNER_HEIGHT + 24 : 0;
  const keyboard = resolveDockKeyboardTranslation({
    centered,
    fullscreen,
    centeredClearance: centeredClearance.value,
    inlineKeyboardGap: placement.keyboardGap,
  });
  const conversationReservation = useInlineSlotReservation(fullscreen && !centered);
  // A centered form has nothing below a card or a chat for the keyboard to cover.
  const inlineCover = useKeyboardCover(placement.restingPadding, coversForContent);
  const cover = centered ? undefined : inlineCover;
  const covered = cover?.covered ?? 0;
  const measureConversationSlot = conversationReservation.measureSlot;
  const measureCoverSlot = inlineCover.measureSlot;
  const measureSlot = useCallback(
    (event: LayoutChangeEvent) => {
      measureConversationSlot(event);
      measureCoverSlot(event);
    },
    [measureConversationSlot, measureCoverSlot],
  );
  const fullscreenSurface = [
    themedStyles.fullscreenComposer,
    {
      paddingTop: insets.top,
      paddingBottom: insets.bottom,
    },
  ];
  const layout = resolveDockStyles({
    centered,
    fullscreen,
    bottomInset,
    contentMaxWidth,
    restingPadding: placement.restingPadding,
    fullscreenSurface,
  });

  // One tree for centered and inline modes so crossing the compact/wide breakpoint
  // updates layout and keyboard translation props in place without remounting the
  // composer or its content. Content and composer ride the keyboard as two views;
  // fullscreen resizes the composer view on every screen so the mode lands with layout
  // (see KeyboardTranslateView).
  return (
    <ComposerViewport
      style={layout.viewport}
      bottomInset={bottomInset}
      keyboardGap={keyboard.composer.keyboardGap}
      restingPadding={centered ? 0 : placement.restingPadding}
      centered={centered}
      fullscreen={fullscreen}
      cover={cover}
      onLayout={centeredClearance.measureViewport}
    >
      <ComposerViewportContent
        style={layout.frame}
        onLayout={centered ? centeredClearance.measureForm : undefined}
      >
        <TranslateView
          style={layout.contentTranslate}
          enabled={keyboard.content.enabled}
          bottomClearance={keyboard.content.bottomClearance}
          keyboardGap={keyboard.content.keyboardGap}
          covered={covered}
        >
          <View
            testID="composer-dock-content"
            collapsable={false}
            style={layout.contentBox}
            pointerEvents="box-none"
          >
            {/* A responder ancestor intercepts native scroll drags on Android Fabric.
                Only unclaimed background touches may reach this sibling. */}
            <ComposerDockBackground style={layout.background} />
            <View style={layout.contentBox} pointerEvents="box-none" onFocus={cover?.onChatFocus}>
              {content}
            </View>
          </View>
        </TranslateView>
        {conversationReservation.spacer}
        <TranslateView
          style={layout.composerTranslate}
          enabled={keyboard.composer.enabled}
          bottomClearance={keyboard.composer.bottomClearance}
          keyboardGap={keyboard.composer.keyboardGap}
          covered={covered}
        >
          <ComposerViewportContent
            style={layout.composerContent}
            onLayout={centered ? undefined : measureSlot}
          >
            <View style={layout.composerSurface}>{composer}</View>
          </ComposerViewportContent>
        </TranslateView>
      </ComposerViewportContent>
      {overlay}
    </ComposerViewport>
  );
}

// Plain React Native styles: these land on Reanimated views, which must not carry
// theme-driven Unistyles (docs/unistyles.md). The content width arrives inline.
const dockStyles = StyleSheet.create({
  viewport: { flex: 1, overflow: "hidden" },
  surface: { flex: 1 },
  content: { flex: 1, justifyContent: "flex-end" },
  composer: { width: "100%", flexShrink: 1 },
  // Gives way long before the message box does when both want more than the slot has.
  cardCap: { width: "100%", flexShrink: 1000, minHeight: 0, overflow: "hidden" },
  card: { width: "100%", flexShrink: 0 },
  // Yoga applies minHeight after maxHeight, so this fills the viewport over the
  // inline cap that ComposerViewportContent keeps animating.
  fullscreenSurface: { flex: 1, minHeight: "100%", width: "100%" },
  fullscreenFill: { flex: 1, minHeight: 0, width: "100%" },
  centeredViewport: { flex: 1, alignItems: "center", justifyContent: "center" },
  centered: { flexShrink: 1, width: "100%" },
  // Reserve the composer's own capped height before the setup scroll view shrinks.
  centeredComposer: { width: "100%", flexShrink: 0 },
  centeredComposerSurface: { width: "100%", flexShrink: 1 },
  setup: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  hiddenSetup: { display: "none" },
  disabledBackground: { pointerEvents: "none" },
});

// The fullscreen composer paints its own surface, including under the safe areas.
const themedStyles = ThemedStyleSheet.create((theme) => ({
  fullscreenComposer: { flex: 1, backgroundColor: theme.colors.surface1 },
}));
