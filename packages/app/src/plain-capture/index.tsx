export { PLAIN_CAPTURE_ACTION_ID } from "./action-id";

/** CleanShot capture exists only in the Mac desktop app (`index.electron.tsx`). */
export function isPlainCaptureSupported(): boolean {
  return false;
}

export function PlainCaptureHost(): null {
  return null;
}
