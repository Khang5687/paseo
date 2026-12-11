import type { Logger } from "pino";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { AgentMessageDelivery } from "../agent/agent-messages/delivery.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import { SaveBeforeArchive, type SaveChat } from "./service.js";

export { SaveBeforeArchive } from "./service.js";

interface SaveBeforeArchiveHost {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  /** The daemon's message queue; null until the server is up. */
  getAgentMessages: () => AgentMessageDelivery | null;
  /** Archives the workspace through the archive lane, like the app's Archive. */
  archive: (workspaceId: string) => Promise<void>;
  publish: (workspaceIds: string[]) => Promise<void>;
  logger: Logger;
}

export function createSaveBeforeArchive(host: SaveBeforeArchiveHost): SaveBeforeArchive {
  const logger = host.logger.child({ module: "save-before-archive" });
  return new SaveBeforeArchive({
    // Subagents answer to their parent chat, so only the top chats of the workspace are asked.
    listChats: async (workspaceId) => {
      const records = (await host.agentStorage.listByWorkspaces([workspaceId])).filter(
        (record) => !record.internal,
      );
      const ids = new Set(records.map((record) => record.id));
      const parentOf = (labels: Record<string, string>) => {
        const parentId = getParentAgentIdFromLabels(labels);
        return parentId && ids.has(parentId) ? parentId : null;
      };
      return records
        .filter((record) => parentOf(record.labels) === null)
        .map(
          (record): SaveChat => ({
            agentId: record.id,
            title: record.title ?? null,
            subagents: records
              .filter((child) => parentOf(child.labels) === record.id)
              .map((child) => ({ agentId: child.id, title: child.title ?? null })),
          }),
        );
    },
    readReply: (agentId) => host.agentManager.getLastReplySinceUserMessage(agentId),
    sendPrompt: async (agentId, text) => {
      const agentMessages = host.getAgentMessages();
      if (!agentMessages) throw new Error("the host is still starting");
      await ensureAgentLoaded(agentId, {
        agentManager: host.agentManager,
        agentStorage: host.agentStorage,
        logger,
      });
      const receipt = await agentMessages.enqueue({
        recipientId: agentId,
        text,
        activeTurnBehavior: "queue",
        clearPendingPermissions: false,
      });
      await receipt.dispatched;
    },
    waitForTurnEnd: async (agentId, signal) => {
      const result = await host.agentManager.waitForAgentEvent(agentId, { signal });
      if (result.permission) return "permission";
      return result.status === "error" ? "error" : "idle";
    },
    archive: host.archive,
    publish: host.publish,
    logger,
  });
}
