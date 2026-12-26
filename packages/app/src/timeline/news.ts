import type { Agent } from "@/stores/session-store";

/**
 * How much later than a chat's last row its news must be before the row is out of date. A chat
 * finishes a moment after its last row, and a long reply is dated by its first words.
 */
const NEWS_AFTER_ROW_MS = 5_000;

type NewsAgent = Pick<Agent, "requiresAttention" | "attentionTimestamp" | "lastUserMessageAt">;

/** When the chat last finished, asked something or got a prompt. */
export function lastNewsAt(agent: NewsAgent): number {
  return Math.max(
    agent.requiresAttention === true ? (agent.attentionTimestamp?.getTime() ?? 0) : 0,
    agent.lastUserMessageAt?.getTime() ?? 0,
  );
}

/** Whether the host has rows after the last one held here, as far as the chat's own row tells. */
export function hasNewsSince(agent: NewsAgent, lastRowAt: number): boolean {
  return lastNewsAt(agent) > lastRowAt + NEWS_AFTER_ROW_MS;
}

const announced = new Set<string>();
const announcedKey = (serverId: string, agentId: string) => JSON.stringify([serverId, agentId]);

/** A notification says a chat has news. The chat's own row can be older than that. */
export const announcedNews = {
  add: (serverId: string, agentId: string) => void announced.add(announcedKey(serverId, agentId)),
  has: (serverId: string, agentId: string) => announced.has(announcedKey(serverId, agentId)),
  taken: (serverId: string, agentId: string) =>
    void announced.delete(announcedKey(serverId, agentId)),
};
