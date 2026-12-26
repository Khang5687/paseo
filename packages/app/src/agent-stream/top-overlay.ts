import { createContext, useContext } from "react";
import { Platform, type ScrollViewProps } from "react-native";
import { FADE_OVERHANG } from "@/components/floating-header";
import { isNative } from "@/constants/platform";
import { useArtBehindContent } from "@/skins/apply-surfaces";

/** The native viewport reserves top clearance under the overlay; web stays in flow. */
export const supportsStreamTopOverlay = isNative;

const StreamTopOverlayContext = createContext(0);

/** Visual-top clearance supplied by the containing layout, in points. */
export const StreamTopOverlayProvider = StreamTopOverlayContext.Provider;

export function useStreamTopOverlayInset(): number {
  return useContext(StreamTopOverlayContext);
}

/** Where text is readable: a header that lies over the content fades out below its own edge. */
export function clearOfHeaderFade(topOverlayInset: number): number {
  return topOverlayInset > 0 ? topOverlayInset + FADE_OVERHANG : 0;
}

const FADE_UNDER_HEADER = { start: FADE_OVERHANG, end: 0 };

/**
 * Over background art the header cuts the chat off instead of painting a fade over it (see
 * `FloatingHeaderLayout`). On Android the scroll view then fades its own content out under that
 * edge; `modules/paseo-scroll` finds where the edge is.
 */
export function useHeaderFadingEdge(topOverlayInset: number): ScrollViewProps["fadingEdgeLength"] {
  const hasArtBehind = useArtBehindContent();
  const fades = Platform.OS === "android" && hasArtBehind && topOverlayInset > 0;
  return fades ? FADE_UNDER_HEADER : 0;
}
