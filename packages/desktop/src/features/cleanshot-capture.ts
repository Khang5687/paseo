/** CleanShot X's URL API action that opens its area picker (https://cleanshot.com/docs-api). */
export const CLEANSHOT_CAPTURE_AREA_URL = "cleanshot://capture-area";

export type CleanShotOpenResult =
  | { status: "opened" }
  | { status: "not-found" }
  | { status: "failed"; message: string };

export interface CleanShotCaptureDeps {
  platform: NodeJS.Platform;
  /** Electron's `app.getApplicationNameForProtocol`: an empty string when no app handles the URL. */
  applicationNameForProtocol(url: string): string;
  openExternal(url: string): Promise<void>;
}

/**
 * Opens CleanShot X's area picker. The URL is fixed here rather than passed from the renderer, so
 * this channel can open nothing else. CleanShot is a Mac app; other platforms report it missing.
 */
export async function openCleanShotCapture(
  deps: CleanShotCaptureDeps,
): Promise<CleanShotOpenResult> {
  if (deps.platform !== "darwin") {
    return { status: "not-found" };
  }
  if (!deps.applicationNameForProtocol(CLEANSHOT_CAPTURE_AREA_URL)) {
    return { status: "not-found" };
  }
  try {
    await deps.openExternal(CLEANSHOT_CAPTURE_AREA_URL);
    return { status: "opened" };
  } catch (error) {
    return { status: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}
