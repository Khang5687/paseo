import path from "node:path";
import type { Logger } from "pino";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentTimelineItem } from "../agent/agent-sdk-types.js";
import type { AgentStorage, StoredAgentRecord } from "../agent/agent-storage.js";
import type { AgentMessageDelivery } from "../agent/agent-messages/delivery.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import { createHandoverCli, runRetireCheck } from "./agent-home.js";
import { createHandoverStore } from "./handover.js";
import { CHEAP_MODEL, READER_PROVIDER } from "./retire.js";
import { SaveBeforeArchive, type WorkspaceChat } from "./service.js";

export { SaveBeforeArchive } from "./service.js";
export { findAgentHome } from "./agent-home.js";

interface SaveBeforeArchiveHost {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  /** This daemon's home: `agent-home retire check` asks this daemon for the chat. */
  paseoHome: string;
  /** The daemon's message queue; null until the server is up. */
  getAgentMessages: () => AgentMessageDelivery | null;
  /** Archives the workspace through the archive lane, like the app's Archive. */
  archive: (workspaceId: string) => Promise<void>;
  /** An archive of the workspace is running, whoever started it. */
  isArchiving: (workspaceId: string) => boolean;
  publish: (workspaceIds: string[]) => Promise<void>;
  logger: Logger;
}

const READER_DENIED =
  "You run unattended for Save, then archive. Nobody can answer; carry on without asking.";

/** Every reply the reader wrote in its turn: it prints one RETIRE block after each chat. */
function readerText(timeline: readonly AgentTimelineItem[]): string {
  let text = "";
  for (const item of timeline) {
    if (item.type === "assistant_message") text += item.text;
    else if (text && !text.endsWith("\n")) text += "\n";
  }
  return text;
}

export function createSaveBeforeArchive(host: SaveBeforeArchiveHost): SaveBeforeArchive {
  const logger = host.logger.child({ module: "save-before-archive" });
  const { agentManager } = host;
  const load = (agentId: string) =>
    ensureAgentLoaded(agentId, { agentManager, agentStorage: host.agentStorage, logger });
  const service = new SaveBeforeArchive({
    listChats: async (workspaceId) => {
      const records = (await host.agentStorage.listByWorkspaces([workspaceId])).filter(
        (record) => !record.internal,
      );
      const ids = new Set(records.map((record) => record.id));
      return records.map((record): WorkspaceChat => {
        const parentId = getParentAgentIdFromLabels(record.labels);
        return {
          agentId: record.id,
          title: record.title ?? null,
          parentId: parentId && ids.has(parentId) ? parentId : null,
          main: record.labels.role === "main",
          cwd: record.cwd,
        };
      });
    },
    readReply: (agentId) => agentManager.getLastReplySinceUserMessage(agentId),
    retireCheck: (agentId, signal) =>
      runRetireCheck({ agentId, paseoHome: host.paseoHome, signal }),
    // The skill's one reader: a hidden Haiku chat on OMP, archived once it answered.
    runReader: async ({ prompt, cwd }, signal) => {
      const reader = await agentManager.createAgent(
        {
          provider: READER_PROVIDER,
          model: CHEAP_MODEL,
          cwd,
          internal: true,
          title: "↳ Save, then archive: chat retire reader",
        },
        undefined,
        { workspaceId: undefined, labels: { role: "helper" } },
      );
      const unsubscribe = agentManager.subscribe(
        (event) => {
          if (event.type !== "agent_stream" || event.event.type !== "permission_requested") return;
          agentManager
            .respondToPermission(reader.id, event.event.request.id, {
              behavior: "deny",
              message: READER_DENIED,
            })
            .catch(() => undefined);
        },
        { agentId: reader.id, includeInternal: true, replayState: false },
      );
      const cancel = () => void agentManager.cancelAgentRun(reader.id).catch(() => undefined);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const result = await agentManager.runAgent(reader.id, prompt);
        return readerText(result.timeline);
      } finally {
        signal.removeEventListener("abort", cancel);
        unsubscribe();
        await agentManager.archiveAgentForClient(reader.id).catch((error: unknown) => {
          logger.warn(
            { err: error, agentId: reader.id },
            "save_before_archive.reader_archive_failed",
          );
        });
      }
    },
    useCheapModel: async (agentId) => {
      const agent = await load(agentId);
      if (agent.provider !== READER_PROVIDER) return null;
      const previous = agent.config.model ?? null;
      await agentManager.applyAgentConfig(agentId, { modelId: CHEAP_MODEL });
      return async () => {
        await agentManager.applyAgentConfig(agentId, { modelId: previous });
      };
    },
    sendPrompt: async (agentId, text) => {
      const agentMessages = host.getAgentMessages();
      if (!agentMessages) throw new Error("the host is still starting");
      await load(agentId);
      const receipt = await agentMessages.enqueue({
        recipientId: agentId,
        text,
        activeTurnBehavior: "queue",
        clearPendingPermissions: false,
      });
      await receipt.dispatched;
    },
    waitForTurnEnd: async (agentId, signal) => {
      const result = await agentManager.waitForAgentEvent(agentId, { signal });
      if (result.permission) return "permission";
      return result.status === "error" ? "error" : "idle";
    },
    handover: createHandoverCli(host.paseoHome),
    handoverStore: createHandoverStore(path.join(host.paseoHome, "archive-handovers.json")),
    listSubagents: async (agentId) =>
      (await host.agentStorage.listActive())
        .filter(
          (record) => !record.internal && getParentAgentIdFromLabels(record.labels) === agentId,
        )
        .map((record) => ({ agentId: record.id, title: record.title ?? null })),
    findChat: async (agentId) => {
      const record = await host.agentStorage.get(agentId);
      if (!record || record.internal) return null;
      return {
        agentId,
        title: record.title ?? null,
        workspaceId: record.workspaceId ?? null,
        parentId: getParentAgentIdFromLabels(record.labels),
        role: record.labels.role ?? null,
        onHold: Boolean(agentManager.getAgent(agentId)?.pausedAt ?? record.pausedAt),
        hidden: host.agentStorage.isHiddenFromAgents(agentId),
        archived: Boolean(record.archivedAt),
      };
    },
    endHold: async (agentId) => {
      await agentManager.setPaused(agentId, false);
    },
    archiveChat: async (agentId) => {
      await agentManager.archiveAgentForClient(agentId);
    },
    isArchiving: host.isArchiving,
    archive: host.archive,
    publish: host.publish,
    logger,
  });
  const isLive = (record: StoredAgentRecord | null) => record !== null && !record.archivedAt;
  host.agentStorage.onRecordChange(({ previous, next }) => {
    if (!previous?.workspaceId || !isLive(previous) || isLive(next)) return;
    void service.chatArchived(previous.workspaceId).catch((error: unknown) => {
      logger.warn({ err: error, agentId: previous.id }, "archive_handover.last_chat_failed");
    });
  });
  return service;
}
