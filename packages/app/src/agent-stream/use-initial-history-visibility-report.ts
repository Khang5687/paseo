import { useLayoutEffect, useRef } from "react";
import { useStableEvent } from "@/hooks/use-stable-event";

type Listener = (visible: boolean) => void;

/**
 * Tells the current listener whether the first fill is visible, including a listener that arrives
 * after the list is already visible. A draft's view stays mounted when its first prompt creates the
 * agent: the draft passes no listener, and the agent's chat stays covered until it hears this.
 * A change of `agentId` reports again too, for a reused view whose listener stays the same.
 *
 * Returns the report itself, for a list that knows it is visible before its next commit. The same
 * answer is never told twice to one listener about one agent.
 */
export function useInitialHistoryVisibilityReport(
  visible: boolean,
  listener: Listener | undefined,
  agentId?: string,
): Listener {
  const lastReportRef = useRef<{
    listener: Listener | undefined;
    agentId: string | undefined;
    visible: boolean;
  } | null>(null);
  const report = useStableEvent((next: boolean) => {
    const last = lastReportRef.current;
    if (last?.visible === next && last.listener === listener && last.agentId === agentId) return;
    lastReportRef.current = { listener, agentId, visible: next };
    listener?.(next);
  });
  useLayoutEffect(() => {
    report(visible);
  }, [listener, visible, agentId, report]);
  return report;
}
