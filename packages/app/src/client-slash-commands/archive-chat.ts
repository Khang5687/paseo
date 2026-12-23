import type { Agent } from "@/stores/session-store";
import { buildArchiveConfirmDialog } from "@/utils/archive-confirm";
import { confirmDialog } from "@/utils/confirm-dialog";
import { getCurrentAgentArchiveImpact } from "@/workspace/archive-impact";

/**
 * `/exit` and `/clear` archive the chat, which stops it and its subagents. They say what stops and
 * wait for a yes before the view moves away or anything ends.
 */
export async function archiveChatByCommand(input: {
  serverId: string;
  agent: Pick<Agent, "id" | "title">;
  leaveChat: () => void;
  archive: () => Promise<void>;
  confirm?: typeof confirmDialog;
}): Promise<void> {
  const { serverId, agent, confirm = confirmDialog } = input;
  const confirmed = await confirm(
    buildArchiveConfirmDialog({
      subject: "agent",
      name: agent.title,
      stops: getCurrentAgentArchiveImpact({ serverId, agentIds: [agent.id] }),
    }),
  );
  if (!confirmed) return;
  input.leaveChat();
  await input.archive();
}
