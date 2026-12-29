import {
  createContext,
  useCallback,
  useContext,
  useRef,
  type ReactElement,
  type ReactNode,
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
import { useDragScrollContainer } from "@/dnd";
import { SPACING } from "@/styles/theme";

/** Shown over and under the text field: its frame and focus ring are drawn around the text. */
const FIELD_ROOM = SPACING[3];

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
}: {
  contentStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
  testID?: string;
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
    showField(() => true);
  }, [showField]);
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
    },
    [dragScrollProps, showField],
  );
  const handleContentLayout = useCallback(
    (event: LayoutChangeEvent) => {
      contentHeight.current = event.nativeEvent.layout.height;
      showField(
        (top, height) =>
          height !== fieldHeight.current && (fieldRef.current !== null || isInSight(top, height)),
      );
    },
    [isInSight, showField],
  );
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offset.current = event.nativeEvent.contentOffset.y;
      dragScrollProps.onScroll(event);
    },
    [dragScrollProps],
  );

  return (
    <ScrollView
      ref={scrollRef}
      onLayout={handleLayout}
      onContentSizeChange={dragScrollProps.onContentSizeChange}
      onScroll={handleScroll}
      scrollEventThrottle={16}
      bounces={false}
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
