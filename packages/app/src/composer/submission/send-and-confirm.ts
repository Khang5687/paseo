import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import {
  isQueuedDeliveryResult,
  isUnknownDeliveryOutcome,
  type MessageDelivery,
} from "@/composer/submission/delivery";

export interface ConfirmedSendInput<TClient> {
  agentId: string;
  clientMessageId: string;
  text: string;
  attachments: readonly unknown[];
  client: TClient;
  /** Sends the message. Every call must carry the same request. */
  send: (client: TClient) => Promise<unknown>;
  /** Asks the host, once it is back, whether it took the message. */
  checkDelivery?: (clientMessageId: string) => Promise<MessageDelivery>;
  /** A connected client whose host runs a repeated message id once, or null. */
  resendClient?: () => TClient | null;
}

/** What the host did with a message it has: ran it, or put it in the agent's queue. */
export type ConfirmedDelivery = Exclude<MessageDelivery, "missing">;

interface UnconfirmedSend {
  content: string;
  delivery: () => Promise<MessageDelivery>;
}

// A link that drops this many sends in a row is not going to carry the next one.
const MAX_SENDS = 3;

// The last send per chat that ended without an answer, for the user's own Retry: it carries a new
// message id, so the host cannot tell it is the same message.
const unconfirmedSends = new Map<string, UnconfirmedSend>();

function contentOf(input: Pick<ConfirmedSendInput<unknown>, "text" | "attachments">): string {
  return JSON.stringify([input.text, input.attachments]);
}

/**
 * Sends and says whether the host ran the message or queued it. A send that lost its answer
 * (dropped connection, no reply in time) may have run on the host, so the host is asked first:
 * handing the text back would get the same message sent twice. A host that does not show it is
 * sent the same message again under the same id. It runs an id once, so that answer is the
 * message's real outcome: delivered, or the host's own reason why not.
 */
export async function sendAndConfirm<TClient>(
  input: ConfirmedSendInput<TClient>,
): Promise<ConfirmedDelivery> {
  const earlier = unconfirmedSends.get(input.agentId);
  unconfirmedSends.delete(input.agentId);
  if (earlier && earlier.content === contentOf(input)) {
    // "queued" drops this send's own row: the host shows the message under the earlier id.
    if ((await earlier.delivery()) !== "missing") return "queued";
  }
  const { checkDelivery, clientMessageId } = input;
  let client = input.client;
  let lostAnswer: unknown = null;
  for (let sends = 1; ; sends += 1) {
    try {
      return isQueuedDeliveryResult(await input.send(client)) ? "queued" : "delivered";
    } catch (error) {
      // A repeat that never left says nothing about the first send.
      const answered =
        !isUnknownDeliveryOutcome(error) && !(lostAnswer && error instanceof DaemonConnectionError);
      if (answered || !checkDelivery) throw error;
      lostAnswer ??= error;
    }
    const delivery = await checkDelivery(clientMessageId);
    if (delivery !== "missing") return delivery;
    const next = sends < MAX_SENDS ? (input.resendClient?.() ?? null) : null;
    if (!next) {
      unconfirmedSends.set(input.agentId, {
        content: contentOf(input),
        delivery: () => checkDelivery(clientMessageId),
      });
      throw lostAnswer;
    }
    client = next;
  }
}
