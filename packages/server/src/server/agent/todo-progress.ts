import type { AgentTaskItem } from "@getpaseo/protocol/agent-types";

export interface TodoProgress {
  completed: number;
  total: number;
}

/**
 * "3 of 7 steps": how far the agent is through its newest to-do list. Undefined for an empty
 * list, so an agent without one shows nothing extra (docs/script-jobs.md).
 */
export function todoProgressOf(items: readonly AgentTaskItem[]): TodoProgress | undefined {
  if (items.length === 0) return undefined;
  const completed = items.filter((item) => item.completed || item.status === "completed").length;
  return { completed, total: items.length };
}
