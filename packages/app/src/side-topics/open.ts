import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { openWorkspaceTargetBeside } from "@/workspace-tabs/open-beside";
import { sideTopicsController, useSideTopicSelectionStore } from "./store";

/**
 * Shows a chat's "By the way" panel: beside the chat on a wide screen, as a sheet over it on a
 * phone. With a question, starts a new topic with it and shows that topic.
 */
export async function openSideTopics(input: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  parentTabId?: string;
  question?: string;
}): Promise<void> {
  const { serverId, agentId } = input;
  // The feature gate: an older host says to update instead of showing an empty panel.
  if (useSessionStore.getState().sessions[serverId]?.serverInfo?.features?.sideTopics !== true) {
    throw new Error(i18n.t("btw.unsupported"));
  }
  const question = input.question?.trim();
  if (question) {
    const topic = await sideTopicsController.ask(serverId, { agentId, question });
    useSideTopicSelectionStore.getState().select(serverId, agentId, topic.id);
  }
  const workspaceKey = buildWorkspaceTabPersistenceKey({
    serverId,
    workspaceId: input.workspaceId,
  });
  if (!workspaceKey) return;
  openWorkspaceTargetBeside({
    workspaceKey,
    target: { kind: "btw", agentId },
    parentTabId: input.parentTabId,
  });
}
