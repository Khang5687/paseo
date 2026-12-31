import {
  getCaptureSettings,
  setCaptureSettings,
  type CaptureSettings,
} from "@getpaseo/expo-two-way-audio";
import { useCallback, useState } from "react";
import type { PhoneCaptureControl } from "./use-phone-capture-settings";

/**
 * Voice capture settings stored on this phone by the native module. Null on iOS and on an
 * Android binary that predates them.
 */
export function usePhoneCaptureSettings(): PhoneCaptureControl | null {
  const [settings, setSettings] = useState<CaptureSettings | null>(getCaptureSettings);
  const change = useCallback((patch: Partial<CaptureSettings>) => {
    if (!setCaptureSettings(patch)) return;
    setSettings((current) => (current ? { ...current, ...patch } : current));
  }, []);
  return settings ? { settings, change } : null;
}
