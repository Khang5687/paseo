import { useLayoutEffect } from "react";

/**
 * Tells the current listener whether the first fill is visible, including a listener that arrives
 * after the list is already visible. A draft's view stays mounted when its first prompt creates the
 * agent: the draft passes no listener, and the agent's chat stays covered until it hears this.
 */
export function useInitialHistoryVisibilityReport(
  visible: boolean,
  listener: ((visible: boolean) => void) | undefined,
): void {
  useLayoutEffect(() => {
    listener?.(visible);
  }, [listener, visible]);
}
