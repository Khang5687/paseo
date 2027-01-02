import type { StreamItem } from "@/types/stream";
import { isTurnContinuation } from "../turn-membership";

interface ReplyRange {
  start: number;
  end: number;
  replyMessageId: string | undefined;
}

/**
 * Adds to the kept replies every reply the agent had finished before it went on by itself,
 * whatever its length. The daemon marks the place with a row (`isTurnContinuation`).
 */
export function withContinuedReplies<Range extends ReplyRange>(input: {
  tail: readonly StreamItem[];
  spans: readonly Range[];
  keptSpans: readonly Range[];
}): readonly Range[] {
  const { tail, spans, keptSpans } = input;
  const kept = new Set(keptSpans);
  const continuedMessageIds = new Set<string>();
  for (let index = 0; index < spans.length - 1; index += 1) {
    const span = spans[index]!;
    if (!hasContinuation(tail, span.end, spans[index + 1]!.start)) continue;
    kept.add(span);
    if (span.replyMessageId !== undefined) continuedMessageIds.add(span.replyMessageId);
  }
  // A row steered into one reply splits it, so its earlier parts stay with it.
  return spans.filter(
    (span) =>
      kept.has(span) ||
      (span.replyMessageId !== undefined && continuedMessageIds.has(span.replyMessageId)),
  );
}

function hasContinuation(tail: readonly StreamItem[], start: number, end: number): boolean {
  for (let index = start; index < end; index += 1) {
    if (isTurnContinuation(tail[index]!)) return true;
  }
  return false;
}
