import type { Logger } from "pino";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import type { AgentManager, ManagedAgent } from "./agent-manager.js";
import type { AgentStorage } from "./agent-storage.js";
import { buildAgentForkContextAttachment, resolveForkCutPoint } from "./activity-curator.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { sendPreparedPromptToAgent } from "./agent-prompt.js";
import { buildAgentPrompt } from "./prompt-attachments.js";
import type { ProjectedTimelineRow } from "./timeline-projection.js";
import type { TimelineWalkBackOptions } from "./timeline/index.js";

export type AgentForkMethod = "native" | "native_with_summary" | "summary";

export interface ForkAgentInput {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  logger: Logger;
  agentId: string;
  boundaryCursor?: { epoch: string; seq: number };
  boundaryMessageId?: string;
  /** Title of the source agent, shown in the summary and used to name the fork. */
  agentTitle: string | null;
}

export interface ForkAgentResult {
  agent: ManagedAgent;
  method: AgentForkMethod;
}

const COMPACTED_HISTORY_PROMPT =
  "This chat was forked. The provider compacted the oldest part of the source conversation before the fork, so the attached chat history is a summary of that part. Treat it as background. Reply with OK only and wait for the next message.";

const SUMMARY_FORK_PROMPT =
  "This chat was forked from another chat. The attached chat history is everything up to the fork point. Treat it as background. Reply with OK only and wait for the next message.";

/**
 * First message for a fork spawned to work on a different task than its source. The fork inherits
 * the source conversation, so without this it would continue the source's work.
 */
export function buildForkTaskPrompt(prompt: string): string {
  return `You are a fork of another agent, started to work on a separate task. Your conversation so far is the context you inherited. Do not continue the task the original agent was working on; the original keeps working on it. Your task:\n\n${prompt}`;
}

type TimelineWalk = (options?: TimelineWalkBackOptions) => AsyncIterable<ProjectedTimelineRow>;

async function hasConversation(walkBack: TimelineWalk): Promise<boolean> {
  for await (const { item } of walkBack()) {
    if (item.type === "user_message" || item.type === "assistant_message") return true;
  }
  return false;
}

async function sendContextMessage(
  input: ForkAgentInput,
  agentId: string,
  text: string,
  attachment: AgentAttachment,
): Promise<void> {
  await sendPreparedPromptToAgent({
    agentManager: input.agentManager,
    agentStorage: input.agentStorage,
    agentId,
    prompt: buildAgentPrompt(text, undefined, [attachment]),
    activeTurnBehavior: "interrupt",
    logger: input.logger,
  });
}

/**
 * Fork an agent into a new agent. The one operation behind the Fork button, the /fork command and
 * the fork agent tool.
 *
 * - Provider with native session fork: fork its session cut at the boundary. If the fork
 *   would not fit the model's context window and the source had compacted history away, add ONE
 *   message carrying a summary of that compacted history.
 * - Any other provider: a fresh agent whose first message is the chat-history summary.
 */
export async function forkAgent(input: ForkAgentInput): Promise<ForkAgentResult> {
  const snapshot = await ensureAgentLoaded(input.agentId, {
    agentManager: input.agentManager,
    agentStorage: input.agentStorage,
    logger: input.logger,
  });
  const head = await input.agentManager.describeTimeline(input.agentId);
  const walkBack: TimelineWalk = (options) =>
    input.agentManager.walkTimelineBack(input.agentId, options);
  const cursorBoundary = input.boundaryCursor
    ? { timelineEpoch: head.epoch, head, cursor: input.boundaryCursor }
    : null;
  const title = input.agentTitle ? `${input.agentTitle} (fork)` : null;

  if (!input.agentManager.supportsNativeFork(snapshot.provider)) {
    const context = await buildAgentForkContextAttachment({
      walkBack,
      cursorBoundary,
      boundaryMessageId: input.boundaryMessageId,
      agentTitle: input.agentTitle,
      cwd: snapshot.cwd,
    });
    const agent = await input.agentManager.createForkSummaryAgent(input.agentId, { title });
    await sendContextMessage(input, agent.id, SUMMARY_FORK_PROMPT, context.attachment);
    return { agent, method: "summary" };
  }

  const cut = await resolveForkCutPoint({
    walkBack,
    cursorBoundary,
    boundaryMessageId: input.boundaryMessageId,
  });
  const forked = await input.agentManager.forkAgentIntoNew(input.agentId, {
    cutBeforeMessageId: cut.cutBeforeMessageId,
    title,
  });

  const wontFit =
    forked.contextWindowUsedTokens !== undefined &&
    forked.contextWindowMaxTokens !== undefined &&
    forked.contextWindowUsedTokens > forked.contextWindowMaxTokens;
  const { compactedBeforeSeq } = cut;
  if (!wontFit || compactedBeforeSeq === null) {
    return { agent: forked.agent, method: "native" };
  }
  const walkCompacted: TimelineWalk = (options) =>
    walkBack({ ...options, beforeSeq: compactedBeforeSeq });
  if (!(await hasConversation(walkCompacted))) {
    return { agent: forked.agent, method: "native" };
  }
  const compacted = await buildAgentForkContextAttachment({
    walkBack: walkCompacted,
    agentTitle: input.agentTitle,
    cwd: snapshot.cwd,
  });
  await sendContextMessage(input, forked.agent.id, COMPACTED_HISTORY_PROMPT, compacted.attachment);
  return { agent: forked.agent, method: "native_with_summary" };
}
