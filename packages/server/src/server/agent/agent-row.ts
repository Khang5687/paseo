import { normalizeThinkingOptionId } from "./agent-projections.js";
import type { StoredAgentRecord } from "./agent-storage.js";

/** What lists and searches filter, order and match a stored agent by, without the whole record. */
export type AgentRow = RowFields & {
  /** The model that ran, else the configured one. */
  model: string | null;
  effectiveThinkingOptionId: string | null;
};

type RowFields = Pick<
  StoredAgentRecord,
  | "id"
  | "provider"
  | "cwd"
  | "workspaceId"
  | "title"
  | "lastStatus"
  | "internal"
  | "background"
  | "createdAt"
  | "updatedAt"
  | "lastActivityAt"
  | "lastUserMessageAt"
  | "archivedAt"
  | "labels"
  | "requiresAttention"
  | "attentionReason"
  | "attentionTimestamp"
  | "pausedBy"
>;

/** The parts of a record a row is made of. */
export type AgentRowSource = RowFields & {
  config?: { model?: string | null; thinkingOptionId?: string | null } | null;
  runtimeInfo?: { model?: string | null; thinkingOptionId?: string | null };
};

export function toAgentRow(record: AgentRowSource): AgentRow {
  return {
    id: record.id,
    provider: record.provider,
    cwd: record.cwd,
    workspaceId: record.workspaceId,
    title: record.title,
    lastStatus: record.lastStatus,
    internal: record.internal,
    background: record.background,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastActivityAt: record.lastActivityAt,
    lastUserMessageAt: record.lastUserMessageAt,
    archivedAt: record.archivedAt,
    labels: record.labels,
    requiresAttention: record.requiresAttention,
    attentionReason: record.attentionReason,
    attentionTimestamp: record.attentionTimestamp,
    pausedBy: record.pausedBy,
    model: record.runtimeInfo?.model ?? record.config?.model ?? null,
    // A run that reports its option, even none, outranks the configured one.
    effectiveThinkingOptionId: normalizeThinkingOptionId(
      record.runtimeInfo && "thinkingOptionId" in record.runtimeInfo
        ? record.runtimeInfo.thinkingOptionId
        : record.config?.thinkingOptionId,
    ),
  };
}
