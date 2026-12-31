import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type Ref,
} from "react";
import {
  ScrollView,
  View,
  type CellRendererProps,
  type FlatList as RNFlatList,
  type FlatListProps,
  type ViewStyle,
} from "react-native";
import { FlatList as GHFlatList } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";
import { useSidebarSurfaceBackdrops } from "@/components/sidebar-surface";
import { withContentDrag } from "@/components/ui/content-drag";
import { EdgeFade } from "@/components/ui/edge-fade";
import { SidebarToastClearance } from "@/components/sidebar/sidebar-toast-region";
import { useRevealInScroll } from "@/components/sidebar/use-reveal-in-scroll";
import { isNative } from "@/constants/platform";
import { useDragScrollContainer, type ScrollableRef } from "@/dnd";

const RevealContext = createContext<((block: View) => Promise<void>) | null>(null);

/**
 * Brings the open chat's row on the screen, once per chat: a list he scrolled keeps its place when
 * he closes and opens it. Null outside the sidebar's list.
 */
type ShowOpenRow = (key: string, row: View) => void;
const ShowOpenRowContext = createContext<ShowOpenRow | null>(null);

export function useShowOpenRow(): ShowOpenRow | null {
  return useContext(ShowOpenRowContext);
}

/** The native container is a one-cell list, and that cell has to fill it like the content does. */
function FillingCell({ children, style, onLayout }: CellRendererProps<number>) {
  return (
    <View style={[style, FILL]} onLayout={onLayout}>
      {children}
    </View>
  );
}

const FILL = { flexGrow: 1 } as const;
const CONTENT_CELL: readonly number[] = [0];
const contentCellKey = () => "content";
const ContentDragFlatList = withContentDrag<FlatListProps<number>, RNFlatList<number>>(
  GHFlatList as unknown as ComponentType<FlatListProps<number> & { ref?: Ref<RNFlatList<number>> }>,
);
// Web vertical ScrollViews default to touch-action: auto, which makes Chromium
// fire pointercancel on horizontal swipes instead of letting closeGesture run.
const WEB_VIEWPORT_TOUCH_STYLE = isNative
  ? undefined
  : ({ touchAction: "pan-y" } as unknown as ViewStyle);

function measure(view: View | null): Promise<{ y: number; height: number } | null> {
  if (!view) return Promise.resolve(null);
  return new Promise((resolve) => {
    view.measureInWindow((_x, y, _width, height) => resolve({ y, height }));
  });
}

/**
 * What floats over the bottom of the sidebar list, in pixels from the list's bottom edge: `list`
 * is the room the list leaves after its last row so that row can scroll clear, and `toasts` is
 * where the toast stage ends.
 */
export interface SidebarListBottomInsets {
  list: number;
  toasts: number;
}

const NO_BOTTOM_INSETS: SidebarListBottomInsets = { list: 0, toasts: 0 };
const BottomInsetsContext = createContext<SidebarListBottomInsets>(NO_BOTTOM_INSETS);
const TopScrimHeightContext = createContext<number>(0);

/** Declares controls floating over the sidebar list's bottom edge. */
export function SidebarListBottomInsetsProvider({
  insets,
  children,
}: {
  insets: SidebarListBottomInsets;
  children: ReactNode;
}) {
  return <BottomInsetsContext.Provider value={insets}>{children}</BottomInsetsContext.Provider>;
}

/** Declares the height of the top dissolve scrim over the sidebar scroll viewport. */
export function SidebarListTopScrimProvider({
  height,
  children,
}: {
  height: number;
  children: ReactNode;
}) {
  return <TopScrimHeightContext.Provider value={height}>{children}</TopScrimHeightContext.Provider>;
}

export function useSidebarListBottomInsets(): SidebarListBottomInsets {
  return useContext(BottomInsetsContext);
}

/** Saved settings reach the list within this long of its first paint. */
const START_MS = 3000;

/** The scrolling body of the sidebar list. */
export function SidebarListScroll({
  leading,
  children,
  testID,
  scrollResetKey,
}: {
  /** Scrolls ahead of the rows, edge to edge: it keeps its own horizontal inset. */
  leading?: ReactNode;
  children: ReactNode;
  testID: string;
  /** Incrementing this resets scroll to top without remounting the persistent native scroll host. */
  scrollResetKey?: number;
}) {
  const viewportRef = useRef<View>(null);
  const contentRef = useRef<View>(null);
  const scrollRef = useRef<ScrollableRef | null>(null);
  const { scrollProps, scrollTo, ScrollScope } = useDragScrollContainer({
    scrollRef,
    axis: "vertical",
  });
  const bottomInsets = useSidebarListBottomInsets();
  const scrollToRow = useCallback((y: number) => void scrollTo(y, { animated: false }), [scrollTo]);
  const { show, replaced, contentChanged, scrolledByApp, release, onTouchStart } =
    useRevealInScroll({
      viewportRef,
      contentRef,
      endInset: bottomInsets.list,
      scrollTo: scrollToRow,
    });
  const [mountedAt] = useState(() => Date.now());
  const prevScrollResetKeyRef = useRef(scrollResetKey);
  useEffect(() => {
    if (scrollResetKey !== undefined && prevScrollResetKeyRef.current !== scrollResetKey) {
      prevScrollResetKeyRef.current = scrollResetKey;
      scrollTo(0, { animated: false });
      // His saved grouping lands just after the list and is no wish to see the top.
      if (Date.now() - mountedAt < START_MS) scrolledByApp(0);
      else release();
    }
  }, [mountedAt, release, scrollResetKey, scrollTo, scrolledByApp]);
  const topScrimHeight = useContext(TopScrimHeightContext);
  const sidebarBackdrop = useSidebarSurfaceBackdrops().base;
  const endClearanceStyle = useMemo(() => ({ height: bottomInsets.list }), [bottomInsets.list]);
  const topScrimStyle = useMemo(
    () => (topScrimHeight > 0 ? [styles.topScrim, { height: topScrimHeight }] : null),
    [topScrimHeight],
  );

  const shownKey = useRef<string | null>(null);
  const showOpenRow = useCallback<ShowOpenRow>(
    (key, row) => {
      if (shownKey.current === key) return replaced(row);
      shownKey.current = key;
      show(row);
    },
    [replaced, show],
  );

  const reveal = useCallback(
    async (block: View) => {
      const [viewport, content, group] = await Promise.all([
        measure(viewportRef.current),
        measure(contentRef.current),
        measure(block),
      ]);
      if (!viewport || !content || !group) return;
      // Scroll until the group's end is in view, but never so far that its header leaves the top.
      const hidden = group.y + group.height - (viewport.y + viewport.height);
      const distance = Math.min(hidden, group.y - viewport.y);
      if (distance <= 0) return;
      const offset = viewport.y - content.y;
      scrollTo(offset + distance, { animated: true });
    },
    [scrollTo],
  );

  const content = useMemo(
    () => (
      <ScrollScope>
        <View ref={contentRef} style={FILL} collapsable={false} onLayout={contentChanged}>
          {leading}
          <View style={styles.rows}>
            <RevealContext.Provider value={reveal}>
              <ShowOpenRowContext.Provider value={showOpenRow}>
                {children}
              </ShowOpenRowContext.Provider>
            </RevealContext.Provider>
          </View>
          <SidebarToastClearance />
          {bottomInsets.list > 0 ? <View style={endClearanceStyle} /> : null}
        </View>
      </ScrollScope>
    ),
    [
      ScrollScope,
      bottomInsets.list,
      children,
      contentChanged,
      endClearanceStyle,
      leading,
      reveal,
      showOpenRow,
    ],
  );
  const renderNativeContent = useCallback(() => content, [content]);

  return (
    <View ref={viewportRef} style={styles.viewport} collapsable={false} onTouchStart={onTouchStart}>
      {isNative ? (
        <ContentDragFlatList
          // Keep vertical scroll and the sidebar close pan mutually exclusive: whichever activates
          // first cancels the other so slow vertical drift during a close drag never scrolls the list.
          // A one-cell FlatList lets nested virtualized SortableLists window rows against this
          // container's viewport so a closed sidebar does not mount every offscreen project.
          ref={scrollRef as unknown as Ref<RNFlatList<number>>}
          data={CONTENT_CELL}
          keyExtractor={contentCellKey}
          renderItem={renderNativeContent}
          extraData={content}
          CellRendererComponent={FillingCell}
          style={styles.viewport}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          {...scrollProps}
          testID={testID}
        />
      ) : (
        <ScrollView
          ref={scrollRef as unknown as Ref<ScrollView>}
          style={[styles.viewport, WEB_VIEWPORT_TOUCH_STYLE]}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          {...scrollProps}
          testID={testID}
        >
          {content}
        </ScrollView>
      )}
      {topScrimStyle ? (
        <EdgeFade
          edge="top"
          solidFraction={0}
          // What the sidebar paints at rest, or a skin shows the fade as a dark band under the
          // nav rows.
          backdrop={sidebarBackdrop}
          style={topScrimStyle}
          testID="sidebar-top-scrim"
        />
      ) : null}
    </View>
  );
}

/**
 * For a sidebar group that opens from its header: call `expanding` as the user opens it, and
 * put `ref` and `onLayout` on the view holding the header and its rows. Rows that would land
 * below the visible area are scrolled into it.
 */
export function useSidebarGroupReveal() {
  const reveal = useContext(RevealContext);
  const ref = useRef<View>(null);
  // Only a press scrolls: a group restored as open must not move the list on load.
  const pending = useRef(false);
  const expanding = useCallback(() => {
    pending.current = true;
  }, []);
  const onLayout = useCallback(() => {
    if (!pending.current) return;
    pending.current = false;
    if (ref.current) void reveal?.(ref.current);
  }, [reveal]);
  return { ref, onLayout, expanding };
}

const styles = StyleSheet.create((theme) => ({
  viewport: {
    flex: 1,
  },
  // Section headers and group blocks carry their own vertical space, so the list adds none.
  // Room for the sidebar toast comes from SidebarToastClearance at the end of the content.
  listContent: {
    flexGrow: 1,
  },
  rows: {
    paddingHorizontal: theme.spacing[2],
  },
  topScrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
}));
