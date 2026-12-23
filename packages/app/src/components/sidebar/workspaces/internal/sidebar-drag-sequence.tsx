import {
  createContext,
  useCallback,
  useContext,
  type MutableRefObject,
  type ReactElement,
} from "react";
import type { ViewStyle } from "react-native";
import type { GestureType } from "react-native-gesture-handler";
import { DraggableList, type DraggableRenderItemInfo } from "@/components/draggable-list";
import { isNative as platformIsNative } from "@/constants/platform";

/**
 * Whether the sidebar that hosts the rows is on screen. A context and not a prop, so opening or
 * closing the sidebar reaches the drag lists without rendering every section and row.
 */
export const SidebarDragHostContext = createContext<boolean | undefined>(undefined);

export interface SidebarDragSequenceProps<T> {
  items: readonly T[];
  keyExtractor: (item: T) => string;
  renderItem: (info: DraggableRenderItemInfo<T>) => ReactElement;
  onReorderKeys: (reorderedVisibleKeys: string[]) => void;
  testID?: string;
  containerStyle?: ViewStyle;
  extraData?: unknown;
  parentGestureRef?: MutableRefObject<GestureType | undefined>;
}

/**
 * The single drag adapter for every reorderable sidebar sequence (pinned rows, manual project
 * workspace rows, and whole project sections). Preserves native `NestableScrollContainer`
 * coordination, simultaneous parent gesture ref, and web dnd-kit drag handles.
 */
export function SidebarDragSequence<T>({
  items,
  keyExtractor,
  renderItem,
  onReorderKeys,
  testID,
  containerStyle,
  extraData,
  parentGestureRef,
}: SidebarDragSequenceProps<T>) {
  const dragGestureHostActive = useContext(SidebarDragHostContext);
  const handleDragEnd = useCallback(
    (reorderedItems: T[]) => {
      onReorderKeys(reorderedItems.map(keyExtractor));
    },
    [keyExtractor, onReorderKeys],
  );

  return (
    <DraggableList
      testID={testID}
      data={items as T[]}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      onDragEnd={handleDragEnd}
      extraData={extraData}
      scrollEnabled={false}
      useDragHandle
      nestable={platformIsNative}
      simultaneousGestureRef={parentGestureRef}
      gestureHostPresented={dragGestureHostActive}
      containerStyle={containerStyle}
    />
  );
}
