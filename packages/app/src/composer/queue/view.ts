import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { splitTodoRunResults } from "@getpaseo/protocol/owner-todo-commands";
import { unwrapScriptMessage } from "@getpaseo/protocol/script-message";
import { unwrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import type { TFunction } from "i18next";
import type { AgentQueueSnapshot } from "@/agent-queue";
import { runTitle } from "@/code-run/run-title";

export interface QueueRowView {
  id: string;
  icon: "agent" | "change_request" | "command" | null;
  /** Who or what queued the message. Null for the user's own messages. */
  label: string | null;
  preview: string;
  attachmentLabel: string | null;
  /** Names the provider the chat moves to when this message is sent. */
  switchLabel: string | null;
  canEdit: boolean;
  disabled: boolean;
  /** Its place in the host's queue, which his messages and the notes share. */
  hostIndex: number;
}

export interface QueueView {
  /** His own messages in send order: the first row goes next. */
  rows: QueueRowView[];
  /** What scripts, other agents and the host send the agent. None of it asks anything of him. */
  notes: QueueRowView[];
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
  const rows: QueueRowView[] = [];
  const notes: QueueRowView[] = [];
  queue.items.forEach((item, hostIndex) => {
    if (item.state === "dispatching" && context.deliveredIds?.has(item.id)) {
      anyDelivered = true;
      return;
    }
    const isNote = isNoteToAgent(item);
    (isNote ? notes : rows).push({
      id: item.id,
      hostIndex,
      ...presentSender(item, context),
      attachmentLabel: item.attachments?.length
        ? context.t("composer.queue.attachmentCount", { count: item.attachments.length })
        : null,
      switchLabel: item.providerSwitch
        ? context.t("composer.queue.switchesTo", {
            provider: context.providerLabel(item.providerSwitch.provider),
          })
        : null,
      canEdit: item.sender.kind === "user" && !isNote,
      disabled: item.state === "dispatching" || queue.busy.has(item.id),
    });
  });
  const isEmpty = rows.length + notes.length === 0;
  return { rows, notes, notice: isEmpty || anyDelivered ? null : presentNotice(queue, context) };
}

/** A message in the queue that he did not write, nor ask a hidden chat to pass on. */
function isNoteToAgent({ sender, text }: PaseoAgentQueueItem): boolean {
  if (sender.kind === "user") return unwrapScriptMessage(splitTodoRunResults(text).text) !== null;
  return !(sender.kind === "agent_message" && sender.ownerRelay);
}

/**
 * Where the host has to put a message so that it stands `toIndex`th among `rows`. The notes
 * between them keep their places.
 */
export function hostIndexFor(
  rows: readonly QueueRowView[],
  messageId: string,
  toIndex: number,
): number {
  const moved = rows.find((row) => row.id === messageId);
  const others = rows.filter((row) => row.id !== messageId);
  // The host takes the message out first, which moves up what stood after it.
  const indexWithoutMoved = (row: QueueRowView) =>
    row.hostIndex - (moved && moved.hostIndex < row.hostIndex ? 1 : 0);
  const next = others[toIndex];
  if (next) return indexWithoutMoved(next);
  const last = others.at(-1);
  return last ? indexWithoutMoved(last) + 1 : 0;
}

export interface QueuePillText {
  text: string;
  /** What a phone says while other pills stand in the row. */
  shared: string;
}

/** The queue in one line: the words of the message that goes next, or how many wait. */
export function queuePillText(
  rows: readonly QueueRowView[],
  { held, heldReason }: Pick<AgentQueueSnapshot, "held" | "heldReason">,
  t: TFunction,
): QueuePillText {
  const count = rows.length;
  if (held) {
    const text = heldReason
      ? t("composer.queue.notSentPill", { count })
      : t("composer.queue.pausedPill", { count });
    return { text, shared: text };
  }
  const waiting = t("composer.queue.waitingPill", { count });
  const [only] = rows;
  const words = count === 1 && only ? only.preview.replace(/\s+/g, " ").trim() : "";
  const text = words ? t("composer.queue.nextPill", { words }) : waiting;
  return { text, shared: waiting };
}

function presentNotice(
  { held, heldReason }: AgentQueueSnapshot,
  { t, waitsForCompaction }: PresentQueueContext,
): string | null {
  if (held && heldReason) return t("composer.queue.notSent", { reason: heldReason });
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
  // The title says which command and how it went; the output is for the agent.
  if (sender.kind === "agent_message" && sender.commandEnded)
    return {
      icon: "command",
      label: t("codeRun.tell.queued"),
      preview: sender.title ?? "",
    };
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
