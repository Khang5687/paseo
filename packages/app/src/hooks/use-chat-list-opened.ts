import { useCallback, useEffect } from "react";
import { useAgentListOverlays } from "@/shell-layout/provider";
import { selectIsAgentListOpen, usePanelStore } from "@/stores/panel-store";

/** Whether the chat list is open right now, and a call each time it opens. */
export function useChatListOpened(onOpened: () => void): () => boolean {
  const isCompact = useAgentListOverlays();
  useEffect(
    () =>
      usePanelStore.subscribe((state, previous) => {
        const opened =
          selectIsAgentListOpen(state, { isCompact }) &&
          !selectIsAgentListOpen(previous, { isCompact });
        if (opened) onOpened();
      }),
    [isCompact, onOpened],
  );
  return useCallback(
    () => selectIsAgentListOpen(usePanelStore.getState(), { isCompact }),
    [isCompact],
  );
}
