import { useCallback, useMemo, useRef, useState } from "react";
import type { FocusEvent, LayoutChangeEvent } from "react-native";
import { useIsCompactFormFactor } from "@/constants/layout";
import { focusedTextInput } from "@/components/ui/text-input/focused-input";

/** What stands around the text box with the cursor: the chat, a card pinned above the message box, or the message box. */
type CursorPlace = "chat" | "card" | "message-box";

export interface KeyboardCover {
  /** How much of the dock's bottom the open keyboard lies over instead of pushing it up. */
  covered: number;
  /** The part of it a pinned card gets as room. */
  roomForCard: number;
  onChatFocus: (event: FocusEvent) => void;
  onCardFocus: (event: FocusEvent) => void;
  onMessageBoxFocus: (event: FocusEvent) => void;
  measureBelowCard: (event: LayoutChangeEvent) => void;
  measureSlot: (event: LayoutChangeEvent) => void;
  /** He speaks into the message box, so it stays in view wherever the cursor is. */
  setSpeaking: (speaking: boolean) => void;
}

/**
 * The dock keeps 16 points above the keyboard, and what stands next below would peek out there: the
 * chat gives up all of it. Between a card and the message box there are 10 more, with the box's grip.
 */
const PEEK = { chat: 16, card: 20 };

/** Android also reports the focus of selectable text, which leaves the keyboard with its text box. */
const isTextBox = (event: FocusEvent): boolean => event.target === focusedTextInput();

/**
 * On a phone the keyboard leaves room for one text box. While the cursor is in a card or in the
 * chat, the keyboard covers what stands below that place, so the message box keeps its layout, its
 * draft and all that runs in it, and comes back with the keyboard's own motion.
 *
 * `covered` stays after the blur: the closing keyboard still has to uncover what it lies over.
 */
export function useKeyboardCover(restingPadding: number, coversForChat: boolean): KeyboardCover {
  const isPhone = useIsCompactFormFactor();
  const [place, setPlace] = useState<CursorPlace>("message-box");
  const [isSpeaking, setSpeaking] = useState(false);
  // Only the place that needs a height renders for it, so a growing message box renders nothing.
  const heights = useRef({ card: 0, chat: 0 });
  const [height, setHeight] = useState(0);
  const measure = useCallback(
    (above: "card" | "chat", value: number) => {
      heights.current[above] = value;
      if (place === above) setHeight(value);
    },
    [place],
  );
  const enter = useCallback((event: FocusEvent, next: CursorPlace) => {
    if (!isTextBox(event)) return;
    setPlace(next);
    if (next !== "message-box") setHeight(heights.current[next]);
  }, []);

  const covered = !isPhone || place === "message-box" || isSpeaking ? 0 : height;
  return useMemo(
    () => ({
      covered,
      roomForCard: place === "card" ? covered : 0,
      onChatFocus: (event) => {
        if (coversForChat) enter(event, "chat");
      },
      onCardFocus: (event) => enter(event, "card"),
      onMessageBoxFocus: (event) => enter(event, "message-box"),
      measureBelowCard: (event) => measure("card", event.nativeEvent.layout.height + PEEK.card),
      measureSlot: (event) =>
        measure("chat", event.nativeEvent.layout.height - restingPadding + PEEK.chat),
      setSpeaking,
    }),
    [covered, coversForChat, enter, measure, place, restingPadding],
  );
}
