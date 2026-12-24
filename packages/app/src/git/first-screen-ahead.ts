import { useEffect, useState } from "react";
import { usePanelStore } from "@/stores/panel-store";

/** After the Changes panel closes: that comes first. */
export const FIRST_SCREEN_DELAY_MS = 500;

/**
 * Whether a hidden Changes panel may have its first screen of files kept ready, so it opens with
 * them drawn. It never starts while the chat list is open: his next tap is there.
 */
export function useFirstScreenAhead(opensNext: boolean): boolean {
  const [isDue, setIsDue] = useState(false);
  const isChatListOpen = usePanelStore((state) => state.mobilePanel.target === "agent-list");
  useEffect(() => (opensNext ? () => setIsDue(false) : undefined), [opensNext]);
  useEffect(() => {
    if (!opensNext || isDue || isChatListOpen) return;
    const timer = setTimeout(() => setIsDue(true), FIRST_SCREEN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isChatListOpen, isDue, opensNext]);
  return opensNext && isDue;
}
