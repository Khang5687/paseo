import type { PhotoEditorProps } from "./types";

// Skia is not in the GPUI build; a draft photo opens in the lightbox, as on web.
export const photoEditorAvailable = false;

export function PhotoEditor(_props: PhotoEditorProps): null {
  return null;
}
