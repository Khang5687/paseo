import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ScrollView,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
// eslint-disable-next-line no-restricted-imports -- Reads which box is typed in; it does not render one.
import { TextInput } from "react-native";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { isWeb } from "@/constants/platform";
import { useKeyboardIsOver } from "@/keyboard/shift";
import { typingScrollTop } from "./chat-side";
import { createTypingGate, type TypedBox } from "./typing-gate";

// Typing an answer in the little room the keyboard leaves the question beside or over its chat:
// the keys around it step aside, and the card scrolls so its words and the whole answer box show.

/** The row that holds the answer box, and the card around it when it has one. */
interface AnswerField {
  card: RefObject<View | null>;
  row: RefObject<View | null>;
}

const typingGate = createTypingGate();

/** For every key that takes an answer box off the screen; see `createTypingGate`. */
export const afterTyping = typingGate.after;

interface AnswerTyping {
  /** The field typed in while the keyboard takes room from the question; else null. */
  field: AnswerField | null;
  onFocus: (field: AnswerField) => void;
  onLeave: (field: AnswerField) => void;
}

const noop = () => {};

/** Outside an area the keyboard takes no room, so nothing has to step aside. */
const AnswerTypingContext = createContext<AnswerTyping>({
  field: null,
  onFocus: noop,
  onLeave: noop,
});

/** The question's part of the board. `below` is what `KeyboardRoom` gets for the same part. */
export function AnswerTypingArea({
  below,
  children,
}: {
  below: number;
  children: ReactNode;
}): ReactElement {
  const crowded = useKeyboardIsOver(below);
  const [focused, setFocused] = useState<AnswerField | null>(null);
  // The next field can take the focus before the last one reports that it lost it.
  const onLeave = useCallback(
    (field: AnswerField) => setFocused((current) => (current === field ? null : current)),
    [],
  );
  const value = useMemo(
    () => ({ field: crowded ? focused : null, onFocus: setFocused, onLeave }),
    [crowded, focused, onLeave],
  );
  return <AnswerTypingContext.Provider value={value}>{children}</AnswerTypingContext.Provider>;
}

/** An answer is being typed and the keyboard leaves the question little room. */
export function useTypingInLittleRoom(): boolean {
  return useContext(AnswerTypingContext).field !== null;
}

/**
 * For a card with an answer box: the refs and focus events the area follows. `hasBox` is false
 * while the card is folded.
 */
export function useAnswerField(hasBox: boolean): AnswerField & {
  box: RefObject<EditingTextInputHandle | null>;
  onFocus: () => void;
  onBlur: () => void;
} {
  const { onFocus, onLeave } = useContext(AnswerTypingContext);
  const card = useRef<View>(null);
  const row = useRef<View>(null);
  const box = useRef<EditingTextInputHandle>(null);
  const field = useMemo(() => ({ card, row }), []);
  const typedBox = useMemo<TypedBox>(
    () => ({
      isFocused: () => box.current?.isFocused() ?? false,
      blur: () => box.current?.blur(),
    }),
    [],
  );
  const handleFocus = useCallback(() => {
    typingGate.enter(typedBox);
    onFocus(field);
  }, [field, onFocus, typedBox]);
  const handleBlur = useCallback(() => {
    onLeave(field);
    typingGate.leave(typedBox);
  }, [field, onLeave, typedBox]);
  // A box taken away, as when the question is answered on another device, reports no blur.
  useEffect(() => (hasBox ? handleBlur : undefined), [handleBlur, hasBox]);
  return useMemo(
    () => ({ card, row, box, onFocus: handleFocus, onBlur: handleBlur }),
    [handleBlur, handleFocus],
  );
}

/** React Native Web has the box itself under the name of React Native's old id. */
function focusedTextInput(): View | null {
  const { State } = TextInput;
  const input: unknown = isWeb ? State.currentlyFocusedField() : State.currentlyFocusedInput();
  return (input as View | undefined) ?? null;
}

/** A card of the app's own with answer boxes in it, as the chat draws a box of questions. */
export function CardWithBoxes({
  style,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}): ReactElement {
  const { row, onFocus, onBlur } = useAnswerField(true);
  const handleFocus = useCallback(() => {
    row.current = focusedTextInput();
    if (row.current) onFocus();
  }, [onFocus, row]);
  return (
    <View style={style} onFocus={handleFocus} onBlur={onBlur} collapsable={false}>
      {children}
    </View>
  );
}

/**
 * Scrolls the card typed in into what the keyboard leaves. `contentRef` and `onContentLayout` go on
 * the one view inside the scroll view. `covered` is how much of the scroll view's foot stays under
 * the keyboard.
 */
export function useTypedCardInView(
  scrollRef: RefObject<ScrollView | null>,
  covered = 0,
): {
  contentRef: RefObject<View | null>;
  onLayout: (event: LayoutChangeEvent) => void;
  onContentLayout: (event: LayoutChangeEvent) => void;
} {
  const { field } = useContext(AnswerTypingContext);
  const contentRef = useRef<View>(null);
  /** The container's padding over the content the cards are measured in. */
  const contentTop = useRef(0);
  const viewHeight = useRef(0);
  const showField = useCallback(() => {
    const content = contentRef.current;
    const row = field?.row.current;
    if (!content || !row) return;
    const card = field.card.current ?? row;
    card.measureLayout(content, (_cardX, cardTop) =>
      row.measureLayout(content, (_rowX, rowTop, _rowWidth, rowHeight) =>
        scrollRef.current?.scrollTo({
          y: typingScrollTop({
            cardTop: contentTop.current + cardTop,
            boxBottom: contentTop.current + rowTop + rowHeight,
            viewHeight: viewHeight.current - covered,
          }),
          animated: false,
        }),
      ),
    );
  }, [covered, field, scrollRef]);
  useEffect(showField, [showField]);
  // The room settles only after the focus: the keyboard comes up, then the keys step aside.
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      viewHeight.current = event.nativeEvent.layout.height;
      showField();
    },
    [showField],
  );
  // A box grows with its words, and the words over it can still be loading.
  const onContentLayout = useCallback(
    (event: LayoutChangeEvent) => {
      contentTop.current = event.nativeEvent.layout.y;
      showField();
    },
    [showField],
  );
  return { contentRef, onLayout, onContentLayout };
}

/** The scroll view around the cards; it brings the card typed in into what the keyboard leaves. */
export function AnswerScrollView({
  style,
  contentContainerStyle,
  children,
}: {
  style: StyleProp<ViewStyle>;
  contentContainerStyle: StyleProp<ViewStyle>;
  children: ReactNode;
}): ReactElement {
  const scrollRef = useRef<ScrollView>(null);
  const { contentRef, onLayout, onContentLayout } = useTypedCardInView(scrollRef);
  return (
    <ScrollView
      ref={scrollRef}
      onLayout={onLayout}
      style={style}
      contentContainerStyle={contentContainerStyle}
      keyboardShouldPersistTaps="handled"
    >
      <View ref={contentRef} onLayout={onContentLayout} collapsable={false}>
        {children}
      </View>
    </ScrollView>
  );
}
