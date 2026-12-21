import { router, type Href } from "expo-router";
import { useCallback } from "react";
import { markBoardPress } from "@/control-board/scene/scene-store";
import { buildBoardRoute } from "@/utils/host-routes";

/**
 * Opens the full-screen control board (docs/control-board.md); it has no sidebar of its own. Every
 * Board button uses it, so the scene's entry time starts at the press.
 */
export function useOpenBoard(beforeOpen?: () => void): () => void {
  return useCallback(() => {
    markBoardPress();
    beforeOpen?.();
    router.push(buildBoardRoute() as Href);
  }, [beforeOpen]);
}
