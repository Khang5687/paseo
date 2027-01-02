import { forwardRef, useCallback, type ReactElement, type Ref } from "react";
import {
  ScrollView as NativeScrollView,
  FlatList as NativeFlatList,
  type NativeScrollEvent,
  type ScrollViewProps,
  type FlatListProps,
} from "react-native";
import {
  ANIMATION_SOURCE,
  ANIMATION_STATUS,
  BottomSheetFlatList,
  BottomSheetScrollView,
  SHEET_STATE,
  useBottomSheetInternal,
  useScrollEventsHandlersDefault,
  type ScrollEventsHandlersHookType,
} from "@gorhom/bottom-sheet";
import { GestureDetector } from "react-native-gesture-handler";
import { usePanelAwareHorizontalScrollGesture } from "@/mobile-panels/gestures";
import {
  useAttachSheetContentDrag,
  useIsInsideBottomSheet,
  useSheetScrollMetricsProps,
  type SheetScrollViewProps,
} from "./bottom-sheet-scope";
import { withContentDrag } from "./content-drag";

// Gorhom forwards to the RN FlatList and ScrollView instances. Its published ref types disagree
// about getScrollResponder; keep that type discrepancy at this boundary.
const SheetScroll = BottomSheetScrollView as unknown as typeof NativeScrollView;
const SheetFlatList = BottomSheetFlatList as unknown as typeof NativeFlatList;

/**
 * Gorhom holds a list at its top until the sheet stands, also against `scrollTo`. This one lets the
 * list keep its place while the sheet comes up for the first time.
 */
const useOpeningSheetHandlers: ScrollEventsHandlersHookType = (scrollableRef, contentOffsetY) => {
  const { handleOnScroll: holdList, ...handlers } = useScrollEventsHandlersDefault(
    scrollableRef,
    contentOffsetY,
  );
  const { animatedSheetState, animatedAnimationState } = useBottomSheetInternal();
  const handleOnScroll = useCallback(
    (event: NativeScrollEvent, context: never) => {
      "worklet";
      const { status, source } = animatedAnimationState.get();
      const isComingUp = source === ANIMATION_SOURCE.MOUNT && status !== ANIMATION_STATUS.STOPPED;
      if (isComingUp || animatedSheetState.get() === SHEET_STATE.CLOSED) return;
      holdList?.(event, context);
    },
    [animatedAnimationState, animatedSheetState, holdList],
  );
  return { ...handlers, handleOnScroll };
};

/** The presentation owns gesture integration; callers keep the React Native API. */
export const ScrollView = forwardRef<NativeScrollView, SheetScrollViewProps>(function ScrollView(
  { opensAnywhere = false, ...props },
  ref,
) {
  const inSheet = useIsInsideBottomSheet();
  const metricsProps = useSheetScrollMetricsProps(
    inSheet && !props.horizontal,
    props.onLayout,
    props.onContentSizeChange,
    props.style,
  );
  if (props.horizontal) {
    return (
      <HorizontalScrollGesture>
        <NativeScrollView {...props} ref={ref} />
      </HorizontalScrollGesture>
    );
  }
  if (inSheet) {
    return (
      <SheetScrollView
        {...props}
        {...metricsProps}
        scrollEventsHandlersHook={opensAnywhere ? useOpeningSheetHandlers : undefined}
        ref={ref}
      />
    );
  }
  return <PageScrollView {...props} ref={ref} />;
});

/** Sideways scrolling looks the same in a sheet and on a page: the scroller keeps its touches. */
function HorizontalScrollGesture({ children }: { children: ReactElement }) {
  const gesture = usePanelAwareHorizontalScrollGesture();
  return <GestureDetector gesture={gesture}>{children}</GestureDetector>;
}

const PageScrollView = withContentDrag<ScrollViewProps, NativeScrollView>(NativeScrollView);

const SheetScrollView = withContentDrag<
  ScrollViewProps & { scrollEventsHandlersHook?: ScrollEventsHandlersHookType },
  NativeScrollView
>(SheetScroll, useAttachSheetContentDrag);

function PresentationFlatList<Item>(props: FlatListProps<Item>, ref: Ref<NativeFlatList<Item>>) {
  const inSheet = useIsInsideBottomSheet();
  const metricsProps = useSheetScrollMetricsProps(
    inSheet && !props.horizontal,
    props.onLayout,
    props.onContentSizeChange,
    props.style,
  );
  if (props.horizontal) {
    return (
      <HorizontalScrollGesture>
        <NativeFlatList {...props} ref={ref} />
      </HorizontalScrollGesture>
    );
  }
  if (inSheet) return <SheetFlatList {...props} {...metricsProps} ref={ref} />;
  return <NativeFlatList {...props} ref={ref} />;
}

// forwardRef erases the item generic. Both implementations expose the RN list methods.
export const FlatList = forwardRef(PresentationFlatList) as <Item>(
  props: FlatListProps<Item> & { ref?: Ref<NativeFlatList<Item>> },
) => ReactElement;
