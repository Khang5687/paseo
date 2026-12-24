import type { McpToolIdentity, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { describeToolCall, type ToolCallDescriptor } from "@/tool-calls/detail-level/grouping";
import type { StreamItem, ThoughtItem, ToolCallItem } from "@/types/stream";

/** What a call's row and its sheet need to present it. */
export interface CallDescription {
  toolName: string;
  mcp?: McpToolIdentity;
  status: ToolCallDescriptor["status"];
  error: unknown;
  detail?: ToolCallDetail;
  metadata?: Record<string, unknown>;
}

export interface OpenCall {
  itemId: string;
  cwd: string | undefined;
  serverId: string | undefined;
  /** The call as its row showed it when pressed. */
  call: CallDescription;
}

/** `thoughtText` is the part of a streaming thought revealed so far. */
export function describeCallItem(
  item: ToolCallItem | ThoughtItem,
  thoughtText?: string,
): CallDescription {
  if (item.kind === "thought") {
    return {
      toolName: "thinking",
      status: item.status === "ready" ? "completed" : "executing",
      error: null,
      detail: { type: "unknown", input: (thoughtText ?? item.text).trimEnd(), output: null },
    };
  }
  const { name, mcp, status, error, detail, metadata } = describeToolCall(item);
  return { toolName: name, mcp, status, error, detail, metadata };
}

/**
 * The call an open sheet shows now. It reads the loaded timeline rather than the row, because the
 * row unmounts when it scrolls away or folds into a group while the sheet is up.
 */
export function readOpenCall(
  open: OpenCall,
  tail: readonly StreamItem[],
  head: readonly StreamItem[],
): CallDescription {
  for (const items of [head, tail]) {
    const item = items.findLast((candidate) => candidate.id === open.itemId);
    if (item?.kind === "tool_call" || item?.kind === "thought") return describeCallItem(item);
  }
  return open.call;
}
