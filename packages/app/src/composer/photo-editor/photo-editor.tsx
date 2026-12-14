import type { PhotoEditorProps } from "./types";

/**
 * The editor draws with Skia, which this app ships on iOS and Android only. On web a draft photo
 * keeps opening in the lightbox.
 */
export const photoEditorAvailable = false;

export function PhotoEditor(_props: PhotoEditorProps): null {
  return null;
}
