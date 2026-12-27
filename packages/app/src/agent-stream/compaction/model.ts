import type { TFunction } from "i18next";
import type { Agent, SessionState, SessionStateWithoutStream } from "@/stores/session-store";
import type { CompactionItem, StreamItem } from "@/types/stream";
import { formatTokenCount } from "@/usage-store/model";
import { formatDuration } from "@/utils/time";

export type CompactionPhase =
  | "running"
  /** The host has nothing compacting, so whatever opened this row died without closing it. */
  | "unfinished"
  | "done"
  | "failed"
  | "stopped";

export type CompactingAgent = Pick<Agent, "compactingSince" | "status" | "pausedAt">;

export function selectCompactingAgent(
  session: SessionStateWithoutStream | undefined,
  agentId: string,
): CompactingAgent | undefined {
  return session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
}

export function isCompacting(agent: CompactingAgent | undefined): boolean {
  return typeof agent?.compactingSince === "string";
}

export function resolveCompactionPhase(input: {
  item: CompactionItem;
  agent: CompactingAgent | undefined;
  isLastRow: boolean;
}): CompactionPhase {
  const { item, agent, isLastRow } = input;
  if (item.status === "completed") {
    if (item.outcome === "failed") return "failed";
    return item.outcome === "canceled" ? "stopped" : "done";
  }
  const since = agent?.compactingSince;
  // COMPAT(compactingSince): added in v0.23.0, remove after 2027-06-24. An older host never says
  // whether a compaction still runs, so an open row counts as running.
  if (since === undefined) return "running";
  // The row and the agent state travel apart, so the row can arrive a moment before the state.
  if (since === null) return isLastRow && agent?.status === "running" ? "running" : "unfinished";
  // The host notes the start just before it records the row; older open rows are leftovers.
  return item.timestamp.getTime() >= Date.parse(since) ? "running" : "unfinished";
}

export function describeCompaction(
  item: CompactionItem,
  phase: CompactionPhase,
  t: TFunction,
): string {
  switch (phase) {
    case "running":
      return t("message.compaction.loading");
    case "unfinished":
      return t("message.compaction.unfinished");
    case "stopped":
      return t("message.compaction.canceled");
    case "failed":
      return item.reason
        ? t("message.compaction.failedReason", { reason: item.reason })
        : t("message.compaction.failed");
    case "done":
      return [
        t("message.compaction.completed"),
        describeTokens(item, t),
        item.durationMs === undefined ? null : formatDuration(item.durationMs),
      ]
        .filter(Boolean)
        .join(" · ");
  }
}

function describeTokens({ preTokens, postTokens }: CompactionItem, t: TFunction): string | null {
  if (!preTokens) return null;
  const before = formatTokenCount(preTokens).toUpperCase();
  if (postTokens === undefined) return t("message.compaction.tokensBefore", { before });
  return t("message.compaction.tokens", {
    before,
    after: formatTokenCount(postTokens).toUpperCase(),
  });
}

/**
 * The bare `/compact` bubble says nothing the line under it does not. The row keeps its place in
 * the timeline, so search, fork and the outline still find it. Words after the command are the
 * user's own and stay.
 */
export function isShownByCompactionLine(
  item: Extract<StreamItem, { kind: "user_message" }>,
  below: StreamItem | null,
): boolean {
  if (below?.kind !== "compaction") return false;
  if (item.images?.length || item.attachments?.length) return false;
  return item.text.trim().toLowerCase() === "/compact";
}

export interface TimelineEnd {
  isCompacting: boolean;
  isTurnActive: boolean;
  hasCompletedFooter: boolean;
  latestItem: StreamItem | undefined;
}

/**
 * Whether the timeline ends in a compaction line that replaces the turn footer: the line carries
 * the spinner and the time. An answer that goes on after its compaction gets its footer back.
 */
export function endsInCompactionLine(input: TimelineEnd): boolean {
  const { isTurnActive, latestItem } = input;
  if (isTurnActive && input.isCompacting) return true;
  if (latestItem?.kind !== "compaction") return false;
  return isTurnActive ? latestItem.trigger === "manual" : !input.hasCompletedFooter;
}

/**
 * Whether queued messages go out as soon as the running compaction ends. A `/compact` turn ends
 * with its compaction, so they all do. A compaction in the middle of an answer hands back to the
 * answer: a message sent to wait for the turn still waits. A paused chat sends nothing until its
 * Resume.
 */
export function selectQueueWaitsForCompaction(
  session: SessionState | undefined,
  agentId: string,
  waitsForTurn: boolean,
): boolean {
  if (!session) return false;
  const agent = selectCompactingAgent(session, agentId);
  if (agent?.pausedAt || !isCompacting(agent)) return false;
  if (!waitsForTurn) return true;
  const isLine = (item: StreamItem) => item.kind === "compaction";
  const line =
    session.agentStreamHead.get(agentId)?.findLast(isLine) ??
    session.agentStreamTail.get(agentId)?.findLast(isLine);
  return line?.kind === "compaction" && line.trigger === "manual";
}
