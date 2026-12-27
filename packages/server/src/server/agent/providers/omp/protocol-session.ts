import { addAbortListener } from "node:events";
import type { Logger } from "pino";
import { JSONL_RPC_DEFAULT_TIMEOUT_MS, supportsJsonlRpcProtocolV2 } from "../jsonl-rpc-process.js";
import { OMP_HANDLED_EVENT_TYPES } from "./rpc-types.js";

const OMP_READY_TIMEOUT_MS = 20_000;

export interface OmpProtocolTransport {
  onMessage(callback: (message: Record<string, unknown>) => void): () => void;
  readonly closed: AbortSignal;
  request(command: Record<string, unknown>, timeoutMs: number | null): Promise<unknown>;
}

export interface OmpProtocolTimeouts {
  readyTimeoutMs?: number;
  requestTimeoutMs?: number;
}

export async function establishOmpProtocol(
  transport: OmpProtocolTransport,
  logger: Logger,
  timeouts: OmpProtocolTimeouts = {},
): Promise<void> {
  const readyTimeoutMs = timeouts.readyTimeoutMs ?? OMP_READY_TIMEOUT_MS;
  const requestTimeoutMs = timeouts.requestTimeoutMs ?? JSONL_RPC_DEFAULT_TIMEOUT_MS;
  const ready = await waitForReady(transport, readyTimeoutMs);
  if (supportsJsonlRpcProtocolV2(ready)) {
    const response = (await transport.request(
      { type: "negotiate_protocol", protocolVersion: 2 },
      requestTimeoutMs,
    )) as { protocolVersion?: unknown } | undefined;
    if (response?.protocolVersion !== 2) throw new Error("OMP did not accept RPC protocol v2");
    logger.debug({}, "Negotiated OMP RPC protocol v2 (chunked frame transport)");
  }
  // OMP spools output Paseo has not read yet and exits once 128 MiB is waiting. Each tool result
  // goes out once per frame that carries it, so dropping frames Paseo ignores keeps a large
  // result under that limit. OMP before 18.3.1 has no filter and sends everything.
  try {
    await transport.request(
      { type: "set_event_filter", events: [...OMP_HANDLED_EVENT_TYPES] },
      requestTimeoutMs,
    );
  } catch (error) {
    transport.closed.throwIfAborted();
    logger.debug({ err: error }, "OMP has no event filter; it sends every session event");
  }
}

function waitForReady(
  transport: OmpProtocolTransport,
  readyTimeoutMs: number,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    transport.closed.throwIfAborted();
    let settled = false;
    let unsubscribeMessage = (): void => {};
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(
            new Error(
              `OMP did not start within ${Math.round(readyTimeoutMs / 1000)} seconds, so nothing was sent to it`,
            ),
          ),
        ),
      readyTimeoutMs,
    );
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribeMessage();
      closeListener[Symbol.dispose]();
      settle();
    };
    const closeListener = addAbortListener(transport.closed, () =>
      finish(() => reject(transport.closed.reason)),
    );
    unsubscribeMessage = transport.onMessage((message) => {
      if (message.type === "ready") finish(() => resolve(message));
    });
  });
}
