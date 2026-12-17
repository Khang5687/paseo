import { useLayoutEffect } from "react";

/**
 * Tells the current listener whether the first fill is visible, including a listener that arrives
 * after the list is already visible. A draft's view stays mounted when its first prompt creates the
 * agent: the draft passes no listener, and the agent's chat stays covered until it hears this.
 * A change of `agentId` reports again too, for a reused view whose listener stays the same.
 */
export function useInitialHistoryVisibilityReport(
  visible: boolean,
  listener: ((visible: boolean) => void) | undefined,
  agentId?: string,
): void {
  useLayoutEffect(() => {
    listener?.(visible);
  }, [listener, visible, agentId]);
}
