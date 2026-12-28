import { selectHostFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";

/** Whether this host takes "go with the agent's pick" as an answer (`formatAnswerLine`). */
export function hostReadsGoWithPick(serverId: string): boolean {
  return selectHostFeature(useSessionStore.getState(), serverId, "questionGoWithPick");
}
