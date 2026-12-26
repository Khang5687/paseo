import { getFocusedAgentId } from "@/plugins/command-center/context";
import type { ScheduleStart } from "@/schedules/schedule-form-model";
import { useVisitStore } from "@/navigation/visit-history/store";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { extractAgentModel } from "@/utils/extract-agent-model";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";

/**
 * What a new schedule starts with when he came to Schedules from a chat: its project, and the
 * provider, model and effort of the agent in front. Null when the last place was no chat, or a
 * chat without a project: a schedule in a project he did not come from would run in the wrong one.
 * Settings or New in between are no place, so the chat before them still counts; the form shows it.
 */
export function readScheduleStart(): ScheduleStart | null {
  const { places, index } = useVisitStore.getState();
  const place = places[index];
  if (place?.kind !== "chat") return null;
  const { serverId, workspaceId } = place;
  const session = useSessionStore.getState().sessions[serverId];
  const cwd = session?.workspaces.get(workspaceId)?.projectRootPath;
  if (!session || !cwd) return null;
  const layoutKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  const layout = layoutKey && useWorkspaceLayoutStore.getState().layoutByWorkspace[layoutKey];
  const agentId = getFocusedAgentId(layout || null);
  const agent = agentId ? session.agents.get(agentId) : undefined;
  if (!agent) return { serverId, cwd };
  return {
    serverId,
    cwd,
    provider: agent.provider,
    model: extractAgentModel(agent) ?? undefined,
    thinkingOptionId: agent.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ?? undefined,
  };
}
