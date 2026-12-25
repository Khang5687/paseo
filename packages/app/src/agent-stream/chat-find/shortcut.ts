import { useCallback, type RefObject } from "react";
import { useActionHandler } from "@/actions";
import { hasActiveOverlay } from "@/keyboard";
import type { PaneFindHandle } from "@/pane-find";
import { useEnclosingPaneFocus } from "@/panels/pane-context";
import { usePanelStore } from "@/stores/panel-store";

/**
 * Cmd+F (Ctrl+F off Apple) opens find in the chat of the focused pane, and selects the words when
 * it is open already.
 */
export function useChatFindShortcut({
  model,
  widget,
  active,
}: {
  model: { open(): void };
  widget: RefObject<PaneFindHandle | null>;
  active: boolean;
}): void {
  const isInteractive = useEnclosingPaneFocus()?.isInteractive ?? true;
  const openFind = useCallback(() => {
    model.open();
    widget.current?.focus();
    // On a phone an open sidebar covers the chat.
    usePanelStore.getState().showMobileAgent();
  }, [model, widget]);
  useActionHandler("paseo/agent.find", openFind, {
    // Some overlays, such as the full-screen message box, take keys without covering the app.
    enabled: () => active && isInteractive && !hasActiveOverlay(),
  });
}
