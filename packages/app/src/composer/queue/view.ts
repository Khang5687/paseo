import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { splitTodoRunResults } from "@getpaseo/protocol/owner-todo-commands";
import { unwrapScriptMessage } from "@getpaseo/protocol/script-message";
import { unwrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import type { TFunction } from "i18next";
import type { AgentQueueSnapshot } from "@/agent-queue";
import { runTitle } from "@/code-run/run-title";

/** Past this many rows the track shows only the first `COLLAPSED_ROWS` until expanded. */
const COLLAPSE_PAST_ROWS = 3;
const COLLAPSED_ROWS = 2;

/**
 * How many rows show until he asks for all of them. With the keyboard up on a phone, two rows and
 * the message box leave nothing of the chat he is answering, so there the queue is only its header.
 */
export function foldedRowCount(total: number, crowded: boolean): number {
  if (crowded) return total > 1 ? 0 : total;
  return total > COLLAPSE_PAST_ROWS ? COLLAPSED_ROWS : total;
}

export interface QueueRowView {
  id: string;
  icon: "agent" | "change_request" | null;
  /** Who or what queued the message. Null for the user's own messages. */
  label: string | null;
  preview: string;
  attachmentLabel: string | null;
  /** Names the provider the chat moves to when this message is sent. */
  switchLabel: string | null;
  canEdit: boolean;
  disabled: boolean;
}

export interface QueueView {
  /** In send order: the first row goes next. */
  rows: QueueRowView[];
  notice: string | null;
}

interface PresentQueueContext {
  t: TFunction;
  /** The current title of an agent this app knows about. */
  agentTitle: (agentId: string, serverId?: string) => string | null;
  providerLabel: (provider: string) => string;
  /** Accepted message ids already committed to the live timeline (only hides `dispatching` rows). */
  deliveredIds?: ReadonlySet<string>;
  /** The running compaction is all that holds the queue. */
  waitsForCompaction?: boolean;
}

export function presentQueue(queue: AgentQueueSnapshot, context: PresentQueueContext): QueueView {
  let anyDelivered = false;
  const visibleItems = context.deliveredIds?.size
    ? queue.items.filter((item) => {
        if (item.state === "dispatching" && context.deliveredIds!.has(item.id)) {
          anyDelivered = true;
          return false;
        }
        return true;
      })
    : queue.items;
  return {
    rows: visibleItems.map((item) => ({
      id: item.id,
      ...presentSender(item, context),
      attachmentLabel: item.attachments?.length
        ? context.t("composer.queue.attachmentCount", { count: item.attachments.length })
        : null,
      switchLabel: item.providerSwitch
        ? context.t("composer.queue.switchesTo", {
            provider: context.providerLabel(item.providerSwitch.provider),
          })
        : null,
      canEdit: item.sender.kind === "user",
      disabled: item.state === "dispatching" || queue.busy.has(item.id),
    })),
    notice: visibleItems.length > 0 && !anyDelivered ? presentNotice(queue, context) : null,
  };
}

function presentNotice(
  { held }: AgentQueueSnapshot,
  { t, waitsForCompaction }: PresentQueueContext,
): string | null {
  if (held) return t("composer.queue.paused");
  return waitsForCompaction ? t("composer.queue.compacting") : null;
}

function presentSender(
  item: PaseoAgentQueueItem,
  { t, agentTitle }: PresentQueueContext,
): Pick<QueueRowView, "icon" | "label" | "preview"> {
  const { sender } = item;
  if (sender.kind === "user") {
    const { text, runs } = splitTodoRunResults(item.text);
    const words = unwrapSpokenInput(text) ?? unwrapScriptMessage(text) ?? text;
    const preview = [words, ...runs.map((run) => runTitle(run, t))].filter(Boolean).join("\n");
    return { icon: null, label: null, preview };
  }
  if (sender.kind === "change_request_update") {
    const isMergeRequest = sender.url.includes("/merge_requests/");
    return {
      icon: "change_request",
      label: t("composer.queue.changeRequestUpdate", { context: isMergeRequest ? "mr" : "" }),
      preview: sender.url,
    };
  }
  const title = agentTitle(sender.agentId, sender.serverId) || sender.title || sender.agentId;
  // Messages written for agents open with blank lines and markup. Run them together so the
  // two preview lines carry text.
  const preview = item.text.replace(/\s+/g, " ").trim();
  if (sender.kind === "agent_message" && sender.ownerRelay) {
    const chat = sender.ownerRelay.agentId ? agentTitle(sender.ownerRelay.agentId) : null;
    return {
      icon: "agent",
      label: chat ? t("hiddenChats.relayedBy", { name: chat }) : t("hiddenChats.relayedByUnknown"),
      preview,
    };
  }
  if (sender.kind === "agent_message") {
    return { icon: "agent", label: t("composer.queue.sentBy", { title }), preview };
  }
  return { icon: "agent", label: t(NOTIFICATION_KEYS[sender.event], { title }), preview };
}

const NOTIFICATION_KEYS = {
  finished: "composer.queue.agentFinished",
  errored: "composer.queue.agentErrored",
  "permission-required": "composer.queue.agentNeedsPermission",
  closed: "composer.queue.agentClosed",
} as const;
