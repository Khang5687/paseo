import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { isTransientSendError } from "@/composer/outbox/model";
import { isUnknownDeliveryOutcome } from "@/composer/submission/delivery";

/** The part of a host client the delivery of an answer uses. */
export interface PermissionAnswerClient {
  respond: (response: AgentPermissionResponse) => Promise<unknown>;
  /** Asks the host whether the request still waits for an answer. */
  isOpen: () => Promise<boolean>;
}

export interface PermissionDeliveryPorts {
  /** The host's client when it is connected now, or null. */
  connectedClient: () => PermissionAnswerClient | null;
  /** Resolves once the host is connected, or with null once the answer is taken back. */
  waitForClient: () => Promise<PermissionAnswerClient | null>;
  /** The answer waits for the host. `mayHaveArrived`: it left once, so it cannot be taken back. */
  onWaiting: (state: { mayHaveArrived: boolean }) => void;
  /** Between two looks at a request the host is working on. */
  pause: () => Promise<void>;
}

/**
 * `closed`: the request ended some other way, and this answer did nothing. `unsure`: this answer
 * left, its reply got lost, and the request ended: by this answer, or by one from another device.
 */
export type PermissionDelivery = "answered" | "closed" | "unsure" | "cancelled";

// A host that keeps dropping the connection in the middle of the answer is not going to take it.
const MAX_ATTEMPTS = 20;
// A yes to a plan can keep the host busy longer than its reply may take.
const MAX_LOOKS = 30;

/**
 * Sends an answer to a pending request, and waits for the host when it is away. After a wait it
 * asks first whether the request is still open: another device may have answered, and an answer
 * whose reply got lost must not be sent twice. Throws the host's own refusal.
 */
export async function deliverPermissionAnswer(
  response: AgentPermissionResponse,
  ports: PermissionDeliveryPorts,
): Promise<PermissionDelivery> {
  let mayHaveArrived = false;
  let lastError: unknown = null;
  const respond = async (client: PermissionAnswerClient): Promise<void> => {
    try {
      await client.respond(response);
    } catch (error) {
      if (isUnknownDeliveryOutcome(error)) mayHaveArrived = true;
      throw error;
    }
  };
  const send = async (client: PermissionAnswerClient): Promise<PermissionDelivery> => {
    try {
      await respond(client);
      return "answered";
    } catch (error) {
      if (isTransientSendError(error)) throw error;
      return settleRefusal(client, error);
    }
  };
  // The host refuses an answer to a request that ended, and one that it is already working on.
  const settleRefusal = async (
    client: PermissionAnswerClient,
    refusal: unknown,
  ): Promise<PermissionDelivery> => {
    if (!(await client.isOpen())) return mayHaveArrived ? "unsure" : "closed";
    if (!mayHaveArrived) throw refusal;
    for (let look = 1; look < MAX_LOOKS; look += 1) {
      await ports.pause();
      if (!(await client.isOpen())) return "answered";
    }
    throw refusal;
  };
  let connected = ports.connectedClient();
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      if (connected) return await send(connected);
      ports.onWaiting({ mayHaveArrived });
      const client = await ports.waitForClient();
      if (!client) return "cancelled";
      if (!(await client.isOpen())) return mayHaveArrived ? "unsure" : "closed";
      return await send(client);
    } catch (error) {
      if (!isTransientSendError(error)) throw error;
      lastError = error;
      connected = null;
    }
  }
  throw lastError;
}
