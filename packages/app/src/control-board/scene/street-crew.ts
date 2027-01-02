import type { NeedsYouSessionInput } from "@/needs-you/model";
import { isWorkspaceRootAgent } from "@/subagents/workspace-root-policy";

/** The host puts this label on every agent a schedule starts. */
const SCHEDULE_LABEL = "paseo.schedule-id";

export interface StreetCrew {
  /** Chats whose own agent is a manager by its label, or runs agents right now. */
  managers: Set<string>;
  /** Agents at work under a chat's own agent, by chat key. */
  helpers: Map<string, number>;
  /** Scheduled runs at work, on every host. */
  drones: number;
}

/** What the board's lists do not say about the people on the street. */
export function readStreetCrew(
  sessions: Readonly<Record<string, Pick<NeedsYouSessionInput, "agents">>>,
): StreetCrew {
  const crew: StreetCrew = { managers: new Set(), helpers: new Map(), drones: 0 };
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const agent of session.agents.values()) {
      if (agent.archivedAt || !agent.workspaceId) continue;
      const chat = `${serverId}:${agent.workspaceId}`;
      const parent = agent.parentAgentId ? session.agents.get(agent.parentAgentId) : undefined;
      const root = isWorkspaceRootAgent(agent, parent);
      const { role } = agent.labels;
      if (root && (role === "main" || role === "manager")) crew.managers.add(chat);
      if (agent.status !== "running") continue;
      if (agent.labels[SCHEDULE_LABEL]) crew.drones += 1;
      if (root) continue;
      crew.managers.add(chat);
      crew.helpers.set(chat, (crew.helpers.get(chat) ?? 0) + 1);
    }
  }
  return crew;
}
