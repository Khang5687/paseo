const announced = new Set<string>();
const takenListeners = new Map<string, () => void>();
const announcedKey = (serverId: string, agentId: string) => JSON.stringify([serverId, agentId]);

/** A notification says a chat has news. The chat's own row can be older than that. */
export const announcedNews = {
  add: (serverId: string, agentId: string) => void announced.add(announcedKey(serverId, agentId)),
  has: (serverId: string, agentId: string) => announced.has(announcedKey(serverId, agentId)),
  taken: (serverId: string, agentId: string) => {
    const key = announcedKey(serverId, agentId);
    announced.delete(key);
    const listener = takenListeners.get(key);
    takenListeners.delete(key);
    listener?.();
  },
  /** One listener for a chat. */
  onceTaken: (serverId: string, agentId: string, listener: () => void) =>
    void takenListeners.set(announcedKey(serverId, agentId), listener),
};
