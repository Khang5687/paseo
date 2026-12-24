import { parseAgentMessage } from "../agent-messages/envelope.js";
import type {
  AgentPromptInput,
  AgentStreamEvent,
  CompactionTimelineItem,
} from "../agent-sdk-types.js";

/** The focus words of a `/compact` prompt, sent by the owner or by another agent. */
export function parseCompactCommand(prompt: AgentPromptInput): { args?: string } | null {
  if (typeof prompt !== "string") return null;
  const message = parseAgentMessage(prompt);
  const text = (message?.source ? message.text : prompt).trim();
  const match = /^\/compact(?:\s+([\s\S]+))?$/i.exec(text);
  if (!match) return null;
  return match[1] ? { args: match[1] } : {};
}

export type CompactionEnd = Pick<
  CompactionTimelineItem,
  "preTokens" | "postTokens" | "outcome" | "reason"
>;

/** The rows that close a manual compaction's marker. */
export function compactionEndEvents(input: {
  provider: string;
  turnId: string | undefined;
  end: CompactionEnd;
}): AgentStreamEvent[] {
  const { provider, turnId, end } = input;
  const events: AgentStreamEvent[] = [
    {
      type: "timeline",
      provider,
      turnId,
      item: { type: "compaction", status: "completed", trigger: "manual", ...end },
    },
  ];
  if (end.outcome === "failed") {
    // COMPAT(compactionOutcomes): added in v0.23.0, remove after 2027-06-24. Clients that cannot
    // read `outcome` call the marker compacted, so they get the failure as a row of its own.
    events.push({
      type: "timeline",
      provider,
      turnId,
      item: {
        type: "error",
        message: `Failed to compact context: ${end.reason ?? "unknown error"}`,
        compaction: true,
      },
    });
  }
  return events;
}
