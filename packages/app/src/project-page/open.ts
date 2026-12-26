import { useCallback } from "react";
import { router, type Href } from "expo-router";
import { buildProjectPageRoute } from "@/utils/host-routes";

/** Opens the project page; the sidebar name, the header menu and the chip menu all use it. */
export function useOpenProjectPage(viewKey: string, onBeforeNavigate?: () => void): () => void {
  return useCallback(() => {
    onBeforeNavigate?.();
    router.navigate(buildProjectPageRoute(viewKey) as Href);
  }, [onBeforeNavigate, viewKey]);
}
