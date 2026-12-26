import type { ReactNode } from "react";
import type { ScrollViewProps, StyleProp, ViewStyle } from "react-native";

/** What the scroll view inside a `ContentFade` takes: spread `props`, and put `style` last. */
export interface ScrollFade {
  style?: ViewStyle;
  props?: Pick<ScrollViewProps, "fadingEdgeLength">;
}

export interface ContentFadeProps {
  /** Length of the fade at the scroller's left edge; 0 while nothing is scrolled out there. */
  left: number;
  /** The same at its right edge. */
  right: number;
  /** The scroller's own size in its parent, for the frame iOS puts around it. */
  style: StyleProp<ViewStyle>;
  children: (fade: ScrollFade) => ReactNode;
}
