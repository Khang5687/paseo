import { createContext, useContext } from "react";
import { FADE_OVERHANG } from "@/components/floating-header";
import { isNative } from "@/constants/platform";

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
