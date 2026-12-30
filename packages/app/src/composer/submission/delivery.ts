import type {
  FetchAgentTimelineOptions,
  FetchAgentTimelinePayload,
} from "@getpaseo/client/internal/daemon-client";
import { planTimelineCatchUpAfter, planTimelineTailFetch } from "@/timeline/timeline-sync-plan";

/**
 * Where a message stands once its send lost its answer: the host ran it (`delivered`), holds it
 * in the agent's queue (`queued`), or never took it (`missing`).
 */
export type MessageDelivery = "delivered" | "queued" | "missing";

/** The host answered a send with "queued": it holds the message in the agent's queue. */
export function isQueuedDeliveryResult(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "deliveryStatus" in result &&
    result.deliveryStatus === "queued"
  );
}

/** The send reached the socket and then lost its answer, so the host may have run it. */
export function isUnknownDeliveryOutcome(error: unknown): boolean {
  return error instanceof Error && "outcome" in error && error.outcome === "unknown";
}

/** The part of a history page the check reads. */
export type DeliveryCheckPage = Pick<
  FetchAgentTimelinePayload,
  "entries" | "hasNewer" | "endCursor"
>;

export interface DeliveryCheckClient {
  fetchAgentTimeline(
    agentId: string,
    options: FetchAgentTimelineOptions,
  ): Promise<DeliveryCheckPage>;
  /** Whether the agent's host queue holds the message. Omit when the host has no queue. */
  queueHolds?: (agentId: string, messageId: string) => Promise<boolean>;
}

export interface DeliveryCheckInput {
  agentId: string;
  clientMessageId: string;
  /** The end of the agent's history the app had when it sent. The message can only come after it. */
  since: { epoch: string; seq: number } | null;
}

// A message the host took is recorded after `since`; a run of tool calls can follow it, so the
// check pages forward through all of them, with a bound against a host that keeps answering.
const MAX_PAGES = 20;

/** Asks the host whether it took the message. Throws when the host cannot be asked. */
export async function findMessageDelivery(
  client: DeliveryCheckClient,
  input: DeliveryCheckInput,
): Promise<MessageDelivery> {
  // The queue first: a message it hands on after this read is in the history read next.
  if (await client.queueHolds?.(input.agentId, input.clientMessageId)) return "queued";
  const id = input.clientMessageId;
  let cursor = input.since ?? undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // The chat's own catch-up asks for the same page, so the two share one request.
    const result = await client.fetchAgentTimeline(
      input.agentId,
      cursor ? planTimelineCatchUpAfter(cursor) : planTimelineTailFetch(),
    );
    const found = result.entries.find(
      ({ item }) =>
        item.type === "user_message" && (item.messageId === id || item.clientMessageId === id),
    )?.item;
    // A refused message is in the history too, but no turn took it.
    if (found) return "returned" in found && found.returned ? "missing" : "delivered";
    if (!cursor || !result.hasNewer || !result.endCursor) return "missing";
    cursor = result.endCursor;
  }
  return "missing";
}

export interface MessageDeliveryCheckPorts {
  /** Resolves with a connected client, or null once `timeoutMs` passes without one. */
  waitForClient: (timeoutMs: number) => Promise<DeliveryCheckClient | null>;
  now?: () => number;
}

/**
 * How long a send whose answer was lost waits for the host to come back before it counts as
 * failed. Longer than a stalled link takes to drop and reconnect at the client's 30 s backoff.
 */
export const DELIVERY_CHECK_TIMEOUT_MS = 5 * 60_000;

/**
 * Waits for the host, then asks it whether it took the message. A check the connection drops
 * waits for the next connection. When the host does not come back in time the message counts as
 * `missing`, so the composer gets the text back as it does for any failed send.
 */
export async function checkMessageDelivery(
  ports: MessageDeliveryCheckPorts,
  input: DeliveryCheckInput,
  timeoutMs = DELIVERY_CHECK_TIMEOUT_MS,
): Promise<MessageDelivery> {
  const now = ports.now ?? Date.now;
  const deadline = now() + timeoutMs;
  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) return "missing";
    const client = await ports.waitForClient(remaining);
    if (!client) return "missing";
    try {
      return await findMessageDelivery(client, input);
    } catch (error) {
      console.warn(
        "[MessageDelivery] Could not ask the host about a send; waiting to retry",
        error,
      );
    }
  }
}
