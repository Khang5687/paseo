import { useCallback, useRef, type ReactElement, type ReactNode } from "react";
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
import { SPACING } from "@/styles/theme";

/** Shown over and under the text field: its frame and focus ring are drawn around the text. */
const FIELD_ROOM = SPACING[3];

/**
 * The part of a track panel that scrolls, for a `ComposerTrackPill` with `ownScroll`. What stands
 * after it in the panel stays on the screen.
 *
 * The keyboard makes this part shorter after the cursor is in a field, so the field is brought
 * back into view then, and again when its words make it taller.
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
  const contentRef = useRef<View>(null);
  const fieldRef = useRef<View | null>(null);
  const viewHeight = useRef(0);
  const offset = useRef(0);

  const showField = useCallback(() => {
    const content = contentRef.current;
    if (!content || !fieldRef.current) return;
    fieldRef.current.measureLayout(content, (_left, top, _width, height) => {
      const next = getScrollOffsetToRevealItem({
        currentOffset: offset.current,
        viewportHeight: viewHeight.current,
        itemTop: top - FIELD_ROOM,
        itemHeight: height + 2 * FIELD_ROOM,
      });
      if (next !== offset.current) scrollRef.current?.scrollTo({ y: next, animated: false });
    });
  }, []);
  const handleFocus = useCallback(() => {
    fieldRef.current = focusedTextInput();
    showField();
  }, [showField]);
  const handleBlur = useCallback(() => {
    fieldRef.current = null;
  }, []);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      viewHeight.current = event.nativeEvent.layout.height;
      showField();
    },
    [showField],
  );
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = event.nativeEvent.contentOffset.y;
  }, []);

  return (
    <ScrollView
      ref={scrollRef}
      onLayout={handleLayout}
      onScroll={handleScroll}
      scrollEventThrottle={16}
      bounces={false}
      keyboardShouldPersistTaps="handled"
      testID={testID ? `${testID}-scroll` : undefined}
    >
      <View
        ref={contentRef}
        onLayout={showField}
        onFocus={handleFocus}
        onBlur={handleBlur}
        collapsable={false}
        style={contentStyle}
        testID={testID}
      >
        {children}
      </View>
    </ScrollView>
  );
}
