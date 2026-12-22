import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type RefObject,
} from "react";
import type { View } from "react-native";
import type { AskRoom } from "./street-size";

// How the question under the street says how much room it needs, so what he answers with starts
// in view (docs/control-board.md, "The street", Size).

interface AskRoomContextValue {
  /** The street's window. */
  street: RefObject<View | null>;
  report: (key: string, room: AskRoom) => void;
}

/** Null where nothing has to make room: no street, or a phone, which rests on the strip. */
export const AskRoomContext = createContext<AskRoomContextValue | null>(null);

/** Refs for the question's scroll window, its content and the first thing in it to answer. */
export interface AskRoomRefs {
  view: RefObject<View | null>;
  content: RefObject<View | null>;
  ask: RefObject<View | null>;
  /** Goes on the layout of `view` and `content`. */
  measure: () => void;
}

interface Box {
  top: number;
  height: number;
}

function measureBox(ref: RefObject<View | null>): Promise<Box | null> {
  return new Promise((resolve) => {
    if (!ref.current) resolve(null);
    else ref.current.measureInWindow((_x, top, _width, height) => resolve({ top, height }));
  });
}

/** `askKey` names the thing `ask` is on; null when nothing is left to answer. */
export function useAskRoom(askKey: string | null): AskRoomRefs {
  const context = useContext(AskRoomContext);
  const view = useRef<View>(null);
  const content = useRef<View>(null);
  const ask = useRef<View>(null);
  const measure = useCallback(() => {
    if (!context || askKey === null) return;
    // Asked for in one go, so all four are of the same layout even while the street glides.
    void Promise.all([context.street, view, content, ask].map(measureBox)).then(
      ([streetBox, viewBox, contentBox, askBox]) => {
        if (!streetBox?.height || !viewBox || !contentBox || !askBox?.height) return;
        context.report(askKey, {
          street: streetBox.height,
          view: viewBox.height,
          needed: askBox.top + askBox.height - contentBox.top,
        });
        return;
      },
    );
  }, [askKey, context]);
  useEffect(measure, [measure]);
  return useMemo(() => ({ view, content, ask, measure }), [measure]);
}
