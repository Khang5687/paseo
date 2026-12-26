import type { OfflineFile } from "@/offline-files/store";

/** A file another app may read: a `content://` address, and what the host said it is. */
export interface OpenWithFile {
  uri: string;
  mimeType: string | null;
}

/**
 * Whether this device can hand a file to an app the owner picks. Only Android has that list (see
 * `open-with.android.ts`): iOS offers other apps through its share sheet.
 */
export const canOpenWith: boolean = false;

export async function openWith(_file: OpenWithFile): Promise<void> {
  throw new Error("Opening a file with another app is not supported on this platform.");
}

export async function openSavedFileWith(_file: OfflineFile): Promise<void> {
  throw new Error("Opening a file with another app is not supported on this platform.");
}
