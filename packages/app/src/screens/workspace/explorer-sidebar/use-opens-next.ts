import { useEffect, useState } from "react";
import { usePanelStore } from "@/stores/panel-store";

export const OPENS_NEXT_DELAY_MS = 1000;

/**
 * Whether the closed drawer of a workspace keeps its content ready. It follows the workspace a
 * moment later, and not while the chat list is open: his next tap is there, and building that
 * content or letting it go must not fall into it.
 */
export function useOpensNext(canOpen: boolean): boolean {
  const [opensNext, setOpensNext] = useState(false);
  const isChatListOpen = usePanelStore((state) => state.mobilePanel.target === "agent-list");
  useEffect(() => {
    if (opensNext === canOpen || isChatListOpen) return;
    const timer = setTimeout(() => setOpensNext(canOpen), OPENS_NEXT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [canOpen, isChatListOpen, opensNext]);
  return opensNext;
}
