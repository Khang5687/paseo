import { useCallback, useEffect, useRef, useState } from "react";
import * as Clipboard from "expo-clipboard";

const COPIED_RESET_MS = 1500;

/** Copies text, and says so for a moment. */
export function useCopied() {
  const [copied, setCopied] = useState(false);
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(reset.current), []);
  const copy = useCallback(async (text: string) => {
    await Clipboard.setStringAsync(text);
    setCopied(true);
    clearTimeout(reset.current);
    reset.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
  }, []);
  return { copied, copy };
}
