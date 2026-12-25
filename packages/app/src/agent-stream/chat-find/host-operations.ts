import { selectHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { planTimelinePromptJump } from "@/timeline/timeline-sync-plan";
import type { ChatFindOperations } from "./model";

export function createHostFindOperations(
  serverId: string,
  agentId: string,
): Pick<ChatFindOperations, "anyAccent" | "search" | "load" | "readAhead"> {
  return {
    anyAccent: () =>
      // COMPAT(timelineSearchAnyAccent): fork-only.
      selectHostFeature(useSessionStore.getState(), serverId, "timelineSearchAnyAccent"),
    async search({ text, anyAccent }, cursor) {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) throw new Error("Host disconnected");
      return client.searchAgentTimeline({
        agentId,
        query: text,
        cursor,
        ...(anyAccent ? { anyAccent } : {}),
      });
    },
    load(epoch, seq) {
      return getHostRuntimeStore().fetchAgentTimeline(
        serverId,
        agentId,
        planTimelinePromptJump({ epoch, seq }),
      );
    },
    readAhead(epoch, seq) {
      return getHostRuntimeStore().readAgentTimelineAhead(
        serverId,
        agentId,
        planTimelinePromptJump({ epoch, seq }),
      );
    },
  };
}
