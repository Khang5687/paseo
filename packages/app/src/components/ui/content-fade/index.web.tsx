import type { ViewStyle } from "react-native";
import type { ContentFadeProps } from "./types";

function fadeStyle(left: number, right: number): ViewStyle {
  const maskImage =
    left > 0 || right > 0
      ? `linear-gradient(to right, transparent, #000 ${left}px, #000 calc(100% - ${right}px), transparent)`
      : "none";
  // React Native's style types do not know the CSS mask properties.
  return { maskImage, WebkitMaskImage: maskImage } as ViewStyle;
}

/** Fades scrolled content out at an edge. See `./index.tsx`. */
export function ContentFade({ left, right, children }: ContentFadeProps) {
  return children({ style: fadeStyle(left, right) });
}
