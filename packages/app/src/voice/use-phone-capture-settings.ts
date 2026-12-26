import type { CaptureSettings } from "@getpaseo/expo-two-way-audio";

export interface PhoneCaptureControl {
  settings: CaptureSettings;
  /** Saves the change on the phone; the next voice start uses it. */
  change: (patch: Partial<CaptureSettings>) => void;
}

/** The browser and desktop own their capture processing; the native file has the Android settings. */
export function usePhoneCaptureSettings(): PhoneCaptureControl | null {
  return null;
}
