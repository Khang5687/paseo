import {
  createContext,
  useCallback,
  useContext,
  useImperativeHandle,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import {
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView as NativeScrollView,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { getScrollOffsetToRevealItem } from "@/components/ui/scroll-reveal";
import { ScrollView } from "@/components/ui/scroll-view";
import { focusedTextInput } from "@/components/ui/text-input/focused-input";
import { isWeb } from "@/constants/platform";
import { useDragScrollContainer } from "@/dnd";
import { SPACING } from "@/styles/theme";

/** Shown over and under the text field: its frame and focus ring are drawn around the text. */
const FIELD_ROOM = SPACING[3];
/** Left above a view shown at the top of the list: a panel's own room above its first one. */
const TOP_ROOM = SPACING[2];
/** How long the list keeps a view at its top while the panel or the keyboard still moves. */
const SETTLE_MS = 2000;

/** The view the list was brought to. */
interface ShownAtTop {
  view: View;
  until: number;
  /** Where the list was sent. */
  offset: number;
  /** It glides there, so where it is now says nothing. */
  isGliding: boolean;
}

export interface TrackScrollHandle {
  /** Scrolls a view to the top of the list, or as far up as the list goes. */
  showAtTop(view: View, options: { animated: boolean }): void;
  /** Whether the list still stands where `showAtTop` left it. */
  isWhereShown(): boolean;
  /** The first of the views, in the list's order, that starts under the list's top edge. */
  findUnderTop(views: readonly View[]): Promise<View | undefined>;
}

type ShowInTrack = (view: View) => () => void;

const ShowInTrackContext = createContext<ShowInTrack>(() => () => {});

/**
 * Shows all of a view that is partly in sight, now and when it grows, as the panel does for the
 * field with the cursor. Once he scrolled away from it, the list stays with him. The panel forgets
 * it when a field gets the cursor, or when the returned function runs. Outside a panel it does
 * nothing.
 */
export function useShowInTrack(): ShowInTrack {
  return useContext(ShowInTrackContext);
}

/**
 * The part of a track panel that scrolls, for a `ComposerTrackPill` with `ownScroll`. What stands
 * after it in the panel stays on the screen.
 *
 * The keyboard makes this part shorter after the cursor is in a field, so the field is brought
 * back into view then, and again when its words make it taller. He may scroll away from it: on a
 * phone the cursor stays in the field while he answers another card, and the list stays with him.
 */
export function ComposerTrackScroll({
  contentStyle,
  children,
  testID,
  ref,
}: {
  contentStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
  testID?: string;
  ref?: Ref<TrackScrollHandle>;
}): ReactElement {
  const scrollRef = useRef<NativeScrollView>(null);
  const { scrollProps: dragScrollProps, ScrollScope } = useDragScrollContainer({
    scrollRef,
    axis: "vertical",
  });
  const contentRef = useRef<View>(null);
  const fieldRef = useRef<View | null>(null);
  const shownRef = useRef<View | null>(null);
  const fieldHeight = useRef(0);
  const contentHeight = useRef(0);
  const viewHeight = useRef(0);
  const offset = useRef(0);
  const shownAtTop = useRef<ShownAtTop | null>(null);

  const placeAtTop = useCallback((animated: boolean) => {
    const content = contentRef.current;
    const shown = shownAtTop.current;
    if (!content || !shown || Date.now() > shown.until) return;
    shown.view.measureLayout(content, (_left, top) => {
      if (shownAtTop.current !== shown || viewHeight.current === 0) return;
      const end = Math.max(contentHeight.current - viewHeight.current, 0);
      const next = Math.min(Math.max(top - TOP_ROOM, 0), end);
      const isThere = shown.isGliding || Math.abs(offset.current - next) <= 1;
      if (next === shown.offset && isThere) return;
      shown.offset = next;
      shown.isGliding = animated;
      scrollRef.current?.scrollTo({ y: next, animated });
      if (!animated) offset.current = next;
    });
  }, []);
  useImperativeHandle(
    ref,
    () => ({
      showAtTop: (view, { animated }) => {
        // The field with the cursor would take the list back when the keyboard moves.
        fieldRef.current = null;
        shownRef.current = null;
        const until = Date.now() + SETTLE_MS;
        shownAtTop.current = { view, until, offset: -1, isGliding: false };
        placeAtTop(animated);
      },
      isWhereShown: () => {
        const shown = shownAtTop.current;
        if (!shown) return false;
        return Date.now() <= shown.until || Math.abs(offset.current - shown.offset) <= 2;
      },
      findUnderTop: async (views) => {
        const content = contentRef.current;
        if (!content) return undefined;
        const tops = await Promise.all(
          views.map(
            (view) =>
              new Promise<number>((resolve) => {
                view.measureLayout(
                  content,
                  (_left, top) => resolve(top),
                  () => resolve(-1),
                );
              }),
          ),
        );
        return views.find((_view, index) => tops[index] - TOP_ROOM > offset.current + 2);
      },
    }),
    [placeAtTop],
  );
  const forgetShownAtTop = useCallback(() => {
    shownAtTop.current = null;
  }, []);

  const showField = useCallback((isWanted: (top: number, height: number) => boolean) => {
    const content = contentRef.current;
    const field = fieldRef.current ?? shownRef.current;
    if (!content || !field) return;
    field.measureLayout(content, (_left, top, _width, height) => {
      if (!isWanted(top, height)) return;
      fieldHeight.current = height;
      const wanted = getScrollOffsetToRevealItem({
        currentOffset: offset.current,
        viewportHeight: viewHeight.current,
        itemTop: top - FIELD_ROOM,
        itemHeight: height + 2 * FIELD_ROOM,
      });
      // A view that just grew is measured before the content's own layout event comes.
      const contentEnd = Math.max(contentHeight.current, top + height);
      const next = Math.min(wanted, Math.max(contentEnd - viewHeight.current, 0));
      if (next === offset.current) return;
      // The scroll event comes later than the next layout may.
      offset.current = next;
      scrollRef.current?.scrollTo({ y: next, animated: false });
    });
  }, []);
  const isInSight = useCallback(
    (top: number, height: number) =>
      top < offset.current + viewHeight.current && top + height > offset.current,
    [],
  );
  const handleFocus = useCallback(() => {
    fieldRef.current = focusedTextInput();
    if (!fieldRef.current) return;
    shownRef.current = null;
    forgetShownAtTop();
    showField(() => true);
  }, [forgetShownAtTop, showField]);
  const handleBlur = useCallback(() => {
    fieldRef.current = null;
  }, []);
  const showInTrack = useCallback<ShowInTrack>(
    (view) => {
      // A field that left the screen with the cursor in it never told of its blur.
      if (fieldRef.current !== focusedTextInput()) fieldRef.current = null;
      shownRef.current = view;
      showField(isInSight);
      return () => {
        if (shownRef.current === view) shownRef.current = null;
      };
    },
    [isInSight, showField],
  );
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      dragScrollProps.onLayout(event);
      const start = offset.current;
      const end = start + viewHeight.current;
      viewHeight.current = event.nativeEvent.layout.height;
      showField((top, height) => top < end && top + height > start);
      placeAtTop(false);
    },
    [dragScrollProps, placeAtTop, showField],
  );
  const handleContentLayout = useCallback(
    (event: LayoutChangeEvent) => {
      contentHeight.current = event.nativeEvent.layout.height;
      showField(
        (top, height) =>
          height !== fieldHeight.current && (fieldRef.current !== null || isInSight(top, height)),
      );
      placeAtTop(false);
    },
    [isInSight, placeAtTop, showField],
  );
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const next = event.nativeEvent.contentOffset.y;
      const shown = shownAtTop.current;
      const left = shown ? Math.abs(next - shown.offset) : 0;
      // A wheel starts no drag. Our own way to the view only ever comes nearer to it.
      if (isWeb && shown && left > Math.abs(offset.current - shown.offset) + 1) shown.until = 0;
      offset.current = next;
      dragScrollProps.onScroll(event);
      // A native list that is still growing stops short of the view.
      if (!isWeb && shown && !shown.isGliding && left > 1) placeAtTop(false);
    },
    [dragScrollProps, placeAtTop],
  );

  return (
    <ScrollView
      ref={scrollRef}
      onLayout={handleLayout}
      onContentSizeChange={dragScrollProps.onContentSizeChange}
      onScroll={handleScroll}
      onScrollBeginDrag={forgetShownAtTop}
      scrollEventThrottle={16}
      bounces={false}
      opensAnywhere
      keyboardShouldPersistTaps="handled"
      testID={testID ? `${testID}-scroll` : undefined}
    >
      <View
        ref={contentRef}
        onLayout={handleContentLayout}
        onFocus={handleFocus}
        onBlur={handleBlur}
        collapsable={false}
        style={contentStyle}
        testID={testID}
      >
        <ShowInTrackContext.Provider value={showInTrack}>
          <ScrollScope>{children}</ScrollScope>
        </ShowInTrackContext.Provider>
      </View>
    </ScrollView>
  );
}
