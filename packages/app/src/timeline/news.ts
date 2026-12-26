const announced = new Set<string>();
const announcedKey = (serverId: string, agentId: string) => JSON.stringify([serverId, agentId]);

/** A notification says a chat has news. The chat's own row can be older than that. */
export const announcedNews = {
  add: (serverId: string, agentId: string) => void announced.add(announcedKey(serverId, agentId)),
  has: (serverId: string, agentId: string) => announced.has(announcedKey(serverId, agentId)),
  taken: (serverId: string, agentId: string) =>
    void announced.delete(announcedKey(serverId, agentId)),
};
