import { isUnreconciledLocalUserMessage, type StreamItem } from "@/types/stream";
import type { AgentStreamReducerEvent } from "@/timeline/session-stream-reducers";

/**
 * Notes on this client's local copies of its own sends that met the host's rows the wrong way. They
 * go to the console as `[send-copy]` warnings (logcat `ReactNativeJS` on Android) and carry ids,
 * seqs, epochs and the load path only, never message text or photos.
 */
export type SendCopyOutcome =
  /** The live row for one of this client's sends matched no local copy. */
  | "live_row_unmatched"
  /** A history page settled a send whose host row sat at a seq this client already covered. */
  | "host_row_missed_live"
  /** A history page acknowledged a send and kept no row for it: the host row is outside the page. */
  | "dropped_without_host_row";

export interface SendCopyNote {
  outcome: SendCopyOutcome;
  agentId: string;
  clientMessageId: string;
  path: string;
  seq?: number;
  epoch?: string;
  cursorEpoch?: string;
  cursorEndSeq?: number;
}

type CursorPosition = { epoch: string; endSeq: number } | undefined;

export function findTimelineSendCopyNotes(input: {
  agentId: string;
  path: string;
  sendingClientMessageIds: readonly string[];
  acknowledgedClientMessageIds: readonly string[];
  tail: readonly StreamItem[];
  head: readonly StreamItem[];
  previousCursor: CursorPosition;
}): SendCopyNote[] {
  const notes: SendCopyNote[] = [];
  const { previousCursor } = input;
  for (const clientMessageId of input.acknowledgedClientMessageIds) {
    if (!input.sendingClientMessageIds.includes(clientMessageId)) continue;
    const base = {
      agentId: input.agentId,
      clientMessageId,
      path: input.path,
      ...(previousCursor
        ? { cursorEpoch: previousCursor.epoch, cursorEndSeq: previousCursor.endSeq }
        : {}),
    };
    const isHostRow = (item: StreamItem) =>
      item.kind === "user_message" &&
      item.clientMessageId === clientMessageId &&
      !isUnreconciledLocalUserMessage(item);
    const row = input.tail.find(isHostRow) ?? input.head.find(isHostRow);
    if (!row) {
      notes.push({ ...base, outcome: "dropped_without_host_row" });
      continue;
    }
    const position = row.timelineCursor;
    if (
      position &&
      previousCursor &&
      position.epoch === previousCursor.epoch &&
      position.anchorSeq <= previousCursor.endSeq
    ) {
      notes.push({
        ...base,
        outcome: "host_row_missed_live",
        seq: position.anchorSeq,
        epoch: position.epoch,
      });
    }
  }
  return notes;
}

export function findLiveSendCopyNotes(input: {
  agentId: string;
  events: readonly AgentStreamReducerEvent[];
  sendingClientMessageIds: readonly string[];
  acknowledgedClientMessageIds: readonly string[];
  previousCursor: CursorPosition;
}): SendCopyNote[] {
  const notes: SendCopyNote[] = [];
  for (const { event, seq, epoch } of input.events) {
    if (event.type !== "timeline" || event.item.type !== "user_message") continue;
    const clientMessageId = event.item.clientMessageId;
    if (!clientMessageId || !input.sendingClientMessageIds.includes(clientMessageId)) continue;
    if (input.acknowledgedClientMessageIds.includes(clientMessageId)) continue;
    notes.push({
      outcome: "live_row_unmatched",
      agentId: input.agentId,
      clientMessageId,
      path: "live",
      ...(seq !== undefined ? { seq } : {}),
      ...(epoch !== undefined ? { epoch } : {}),
      ...(input.previousCursor
        ? { cursorEpoch: input.previousCursor.epoch, cursorEndSeq: input.previousCursor.endSeq }
        : {}),
    });
  }
  return notes;
}

const SEND_COPY_WARNINGS_PER_MINUTE = 20;
const SEND_COPY_REMEMBERED_KEYS = 500;
const warnedKeys = new Set<string>();
let windowStartedAt = 0;
let windowCount = 0;

/** One warning per send and outcome, at most 20 a minute. */
export function warnSendCopyNotes(notes: readonly SendCopyNote[], now = Date.now()): void {
  for (const note of notes) {
    const key = `${note.outcome}:${note.clientMessageId}`;
    if (warnedKeys.has(key)) continue;
    if (now - windowStartedAt >= 60_000) {
      windowStartedAt = now;
      windowCount = 0;
    }
    if (windowCount >= SEND_COPY_WARNINGS_PER_MINUTE) return;
    windowCount += 1;
    if (warnedKeys.size >= SEND_COPY_REMEMBERED_KEYS) warnedKeys.clear();
    warnedKeys.add(key);
    console.warn(`[send-copy] ${note.outcome}`, note);
  }
}
