import type { Logger } from "pino";

import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import { sendPreparedPromptToAgent } from "../agent/agent-prompt.js";
import { forkAgent } from "../agent/fork-agent.js";
import type { MakeSideTopicChat } from "./side-topics-service.js";

export function buildMakeChatPrompt(talk: string): string {
  return [
    "[Paseo by the way] You are a fork of another agent, made from a side topic (“by the way”) " +
      "the user had with a read-only copy of you. The original agent keeps working on its own " +
      "task; do not continue that task. This chat has full power: you may edit files, run " +
      "commands and message agents when the user asks.",
    "",
    "The side talk:",
    talk,
    "",
    "Reply in one or two short lines with where the side topic stands, then wait for the user's " +
      "next message.",
  ].join("\n");
}

/**
 * "Make it a chat": fork the source chat (same project, full memory) through the same path as
 * the Fork button, name it after the topic, and hand it the side talk.
 */
export function createMakeSideTopicChat(deps: {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  logger: Logger;
}): MakeSideTopicChat {
  return async ({ sourceAgentId, topicTitle, talk }) => {
    const record = await deps.agentStorage.get(sourceAgentId);
    const forked = await forkAgent({
      agentManager: deps.agentManager,
      agentStorage: deps.agentStorage,
      logger: deps.logger,
      agentId: sourceAgentId,
      agentTitle: record?.title ?? null,
    });
    const agentId = forked.agent.id;
    await deps.agentManager.setTitle(agentId, topicTitle);
    // A summary fork is still answering its context message; the talk goes after it.
    if (forked.method !== "native") await deps.agentManager.waitForAgentEvent(agentId);
    await sendPreparedPromptToAgent({
      agentManager: deps.agentManager,
      agentStorage: deps.agentStorage,
      agentId,
      prompt: buildMakeChatPrompt(talk),
      logger: deps.logger,
    });
    return agentId;
  };
}
