import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";
import { usePathname } from "expo-router";
import type { ShellIntent } from "@/shell-layout/types";
import { useViewportSnapshot, ViewportContext } from "@/shell-layout/viewport-context";
import { isWatchColumnRoute, resolveViewportBesideWatchColumn } from "./model";
import { useWatchColumnStore } from "./store";

const WatchColumnVisibleContext = createContext(false);

/**
 * Decides whether the Watch column shows and, while it does, hands the shell a window that is
 * narrower by the column. Mount it around `ShellLayoutProvider`.
 */
export function WatchColumnProvider({
  intent,
  children,
}: {
  intent: ShellIntent;
  children: ReactNode;
}): ReactElement {
  const eligible = isWatchColumnRoute(usePathname());
  const open = useWatchColumnStore((state) => state.open);
  const viewport = useViewportSnapshot();
  const beside = useMemo(
    () => (open && eligible ? resolveViewportBesideWatchColumn(viewport, intent) : null),
    [eligible, intent, open, viewport],
  );
  return (
    <WatchColumnVisibleContext.Provider value={beside !== null}>
      <ViewportContext.Provider value={beside ?? viewport}>{children}</ViewportContext.Provider>
    </WatchColumnVisibleContext.Provider>
  );
}

export function useWatchColumnVisible(): boolean {
  return useContext(WatchColumnVisibleContext);
}
