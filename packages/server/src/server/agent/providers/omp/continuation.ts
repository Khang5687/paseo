import { randomUUID } from "node:crypto";
import type { AgentTimelineItem } from "../../agent-sdk-types.js";
import { OmpTodoReminderEventSchema, type OmpAgentMessage } from "./rpc-types.js";

/** Whether the agent ended its work with this reply: it said something and asked for no tool. */
export function isFinishedOmpAnswer(message: OmpAgentMessage | null): boolean {
  if (message?.role !== "assistant" || message.stopReason !== "stop") return false;
  return message.content.some((part) => part.type === "text" && part.text.trim() !== "");
}

export function ompTodoReminderLabel(event: unknown): string | null {
  const parsed = OmpTodoReminderEventSchema.safeParse(event);
  if (!parsed.success) return null;
  const count = parsed.data.todos.length;
  return `${count} open ${count === 1 ? "to-do" : "to-dos"}`;
}

/**
 * The row after an answer the agent had finished before OMP went on in the same turn. The app
 * keeps that answer visible when the turn folds; it knows the row by its name (`isTurnContinuation`
 * in `packages/app/src/agent-stream/turn-membership.ts`).
 */
export function ompContinuationItem(label: string): AgentTimelineItem {
  return {
    type: "tool_call",
    callId: `omp-turn-continued:${randomUUID()}`,
    name: "turn_continued",
    status: "completed",
    error: null,
    detail: { type: "plain_text", label, icon: "sparkles" },
    metadata: { synthetic: true, source: "omp_turn_continued" },
  };
}
