import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  FlatList,
  Text,
  View,
  type CellRendererProps,
  type LayoutChangeEvent,
  type ListRenderItem,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { HighlightToken } from "@getpaseo/highlight/themes";
import { CodeCircleLayer } from "@/code-note/circle-layer.native";
import type { CodeBand, CodeRowBox } from "@/code-note/model";
import { CodeNoteSheet } from "@/code-note/sheet";
import { useCodeNote } from "@/code-note/use-code-note";
import { syntaxTokenStyleFor } from "@/styles/syntax-token-styles";
import type { WorkspaceFileLocation } from "@/workspace/file-open";
import type { WorkspaceRef } from "@/workspace/ref";
import type { EditorVisualTheme } from "../editor/extensions.web";
import { FilePanelLoading } from "../../loading";
import type { SourcePresentation } from "./presentation";
import { pickSourceLines } from "./code-note";
import { createRowHeights, type RowHeights } from "./row-heights";
import { buildSourceLines } from "./source-lines";

interface FileSourceViewProps {
  content: string;
  filename: string;
  location: WorkspaceFileLocation;
  navigationRevision: number;
  presentation: Exclude<SourcePresentation, "unsupported">;
  theme: EditorVisualTheme;
  /** Where circled lines go as a note. Without it the lines cannot be circled. */
  workspace?: WorkspaceRef;
}

/** Lines past the opening line highlighted before the rest of a large file. */
const FIRST_LINES = 200;
const GUTTER_WIDTH = 56;
/** A line that does not wrap, about. */
const ROW_HEIGHT = 20;

interface DrawnRows {
  /** Where each drawn line sits in the list's content, by line index. */
  boxes: Map<number, CodeRowBox>;
  heights: RowHeights;
  onMeasured: (index: number) => void;
}

const DrawnRowsContext = createContext<DrawnRows | null>(null);

/**
 * A virtualized, read-only source view. Shows Loading until the lines around the opening line are
 * highlighted; the rest highlight in the background. A changed file keeps showing the previous
 * lines until its own are ready.
 */
export function FileSourceView({
  content,
  filename,
  location,
  navigationRevision,
  presentation,
  workspace,
}: FileSourceViewProps) {
  const listRef = useRef<FlatList<HighlightToken[]>>(null);
  const [lines, setLines] = useState<HighlightToken[][] | null>(null);
  const [rowBoxes] = useState(() => new Map<number, CodeRowBox>());
  // With a guess for lines it has drawn, the list would shift them each time it drops some.
  const [rowHeights] = useState(() => createRowHeights(ROW_HEIGHT));
  const layoutOfLine = useCallback(
    (_data: unknown, index: number) => rowHeights.layoutOf(index),
    [rowHeights],
  );
  const viewHeight = useRef(0);
  // The line to bring to the middle, until a finger scrolls.
  const landingIndex = useRef<number | null>(null);
  const land = useCallback(
    (index: number) => {
      const box = rowBoxes.get(index);
      if (index !== landingIndex.current || !box) return;
      const offset = Math.max(0, box.top - (viewHeight.current - box.height) / 2);
      listRef.current?.scrollToOffset({ offset, animated: false });
    },
    [rowBoxes],
  );
  const drawnRows = useMemo(
    () => ({ boxes: rowBoxes, heights: rowHeights, onMeasured: land }),
    [land, rowBoxes, rowHeights],
  );
  const stopLanding = useCallback(() => {
    landingIndex.current = null;
  }, []);
  const trackHeight = useCallback(
    (event: LayoutChangeEvent) => {
      viewHeight.current = event.nativeEvent.layout.height;
      if (landingIndex.current !== null) land(landingIndex.current);
    },
    [land],
  );
  const scrollTop = useRef(0);
  const trackScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollTop.current = event.nativeEvent.contentOffset.y;
  }, []);
  const readScrollTop = useCallback(() => scrollTop.current, []);
  // Navigating within the file does not rebuild its lines; a new build starts at the latest line.
  const openingLine = useRef(location.lineStart);
  useEffect(() => {
    openingLine.current = location.lineStart;
  });
  useEffect(() => {
    const firstLines = (openingLine.current ?? 1) + FIRST_LINES;
    return buildSourceLines({ content, filename, presentation, firstLines }, setLines);
  }, [content, filename, presentation]);
  const lineCount = lines?.length ?? 0;
  useEffect(() => {
    if (!location.lineStart || lineCount === 0) return;
    const index = Math.min(location.lineStart - 1, lineCount - 1);
    landingIndex.current = index;
    // Lines wrap, so this lands near the line and draws it; `land` then goes to where it is, again
    // each time a line above it turns out taller or shorter.
    listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
    land(index);
  }, [land, lineCount, location.lineStart, navigationRevision]);
  if (!lines) return <FilePanelLoading />;
  const list = (
    <FlatList
      ref={listRef}
      data={lines}
      keyExtractor={sourceLineKey}
      initialNumToRender={24}
      windowSize={9}
      getItemLayout={layoutOfLine}
      renderItem={renderSourceLine}
      CellRendererComponent={MeasuredSourceCell}
      onLayout={trackHeight}
      onScrollBeginDrag={stopLanding}
      onScroll={workspace ? trackScroll : undefined}
      scrollEventThrottle={workspace ? 16 : undefined}
    />
  );
  return (
    <DrawnRowsContext.Provider value={drawnRows}>
      {workspace ? (
        <SourceCodeNote
          workspace={workspace}
          path={filename}
          lines={lines}
          rowBoxes={rowBoxes}
          scrollOffset={readScrollTop}
        >
          {list}
        </SourceCodeNote>
      ) : (
        list
      )}
    </DrawnRowsContext.Provider>
  );
}

function SourceCodeNote({
  workspace,
  path,
  lines,
  rowBoxes,
  scrollOffset,
  children,
}: {
  workspace: WorkspaceRef;
  path: string;
  lines: HighlightToken[][];
  rowBoxes: ReadonlyMap<number, CodeRowBox>;
  scrollOffset: () => number;
  children: ReactNode;
}) {
  const flow = useCodeNote(workspace);
  const { onCircle, open } = flow.circle;
  const pickLines = useCallback(
    (band: CodeBand) => pickSourceLines({ path, lines, rowBoxes, band }),
    [lines, path, rowBoxes],
  );
  return (
    <>
      <CodeCircleLayer
        gutterWidth={GUTTER_WIDTH}
        scrollOffset={scrollOffset}
        pickLines={pickLines}
        onCircle={onCircle}
        holdStroke={open}
      >
        {children}
      </CodeCircleLayer>
      <CodeNoteSheet flow={flow} />
    </>
  );
}

/** A list cell that records where it sits and how tall it is; a wrapped line is taller. */
function MeasuredSourceCell({
  index,
  style,
  onLayout,
  children,
}: CellRendererProps<HighlightToken[]>) {
  const rows = useContext(DrawnRowsContext);
  const measure = useCallback(
    (event: LayoutChangeEvent) => {
      const { y, height } = event.nativeEvent.layout;
      rows?.boxes.set(index, { top: y, height });
      rows?.heights.set(index, height);
      onLayout?.(event);
      rows?.onMeasured(index);
    },
    [index, onLayout, rows],
  );
  // A dropped row's box goes stale: lines above it may still be measured.
  useEffect(
    () => () => {
      rows?.boxes.delete(index);
    },
    [index, rows],
  );
  return (
    <View style={style} onLayout={measure}>
      {children}
    </View>
  );
}

interface SourceLineProps {
  tokens: HighlightToken[];
  number: number;
}

// Finishing the highlight replaces every line; the lines already highlighted stay as they were.
const SourceLineView = memo(function SourceLineView({ tokens, number }: SourceLineProps) {
  // A token's offset in its line identifies it; its text and style can repeat.
  let offset = 0;
  return (
    <View style={styles.line}>
      <Text style={styles.gutter}>{number}</Text>
      <Text selectable style={styles.text}>
        {tokens.map((token) => {
          const key = offset;
          offset += token.text.length;
          return (
            <Text key={key} style={syntaxTokenStyleFor(token.style)}>
              {token.text}
            </Text>
          );
        })}
      </Text>
    </View>
  );
}, sameSourceLine);

function sameSourceLine(previous: SourceLineProps, next: SourceLineProps): boolean {
  return (
    previous.number === next.number &&
    previous.tokens.length === next.tokens.length &&
    previous.tokens.every(
      (token, index) =>
        token.text === next.tokens[index].text && token.style === next.tokens[index].style,
    )
  );
}

function sourceLineKey(_tokens: HighlightToken[], index: number): string {
  return String(index);
}

const renderSourceLine: ListRenderItem<HighlightToken[]> = ({ item, index }) => (
  <SourceLineView tokens={item} number={index + 1} />
);

const styles = StyleSheet.create((theme) => ({
  line: { flexDirection: "row", minHeight: theme.fontSize.code * 1.45 },
  gutter: {
    width: GUTTER_WIDTH,
    paddingRight: theme.spacing[3],
    textAlign: "right",
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  text: {
    flex: 1,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    lineHeight: theme.fontSize.code * 1.45,
  },
}));
