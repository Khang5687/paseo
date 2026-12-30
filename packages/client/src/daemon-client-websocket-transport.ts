import type {
  DaemonTransportFactory,
  WebSocketFactory,
  WebSocketLike,
} from "./daemon-client-transport-types.js";
import { isLocalWebSocketUrl } from "@getpaseo/protocol/daemon-endpoints";
import { DaemonConnectionError } from "./daemon-connection-error.js";
import { extractRelayMessage } from "./daemon-client-transport-utils.js";

type GlobalWebSocketConstructor = new (
  url: string,
  protocols?: string | string[],
  options?: { headers?: Record<string, string> },
) => WebSocketLike;

function getGlobalWebSocket(): GlobalWebSocketConstructor {
  const globalWs = (globalThis as { WebSocket?: GlobalWebSocketConstructor }).WebSocket;
  if (!globalWs) {
    throw new Error("WebSocket is not available in this runtime");
  }
  return globalWs;
}

export function defaultWebSocketFactory(
  url: string,
  options?: { headers?: Record<string, string>; protocols?: string[] },
): WebSocketLike {
  const globalWs = getGlobalWebSocket();
  if (options?.protocols === undefined) {
    return new globalWs(url);
  }
  return new globalWs(url, options.protocols);
}

// React Native and Node-compatible WebSocket implementations accept this extra options object.
// Keep it out of the standard browser factory above.
export function nativeWebSocketFactory(
  url: string,
  options?: { headers?: Record<string, string>; protocols?: string[] },
): WebSocketLike {
  return new (getGlobalWebSocket())(url, options?.protocols, { headers: options?.headers });
}

// React Native leaves bufferedAmount at zero, including while native output is queued.
nativeWebSocketFactory.supportsDrain = false;

/** A send that leaves more than this in the socket resolves once the rest has left. */
const MAX_BUFFERED_BYTES = 1024 * 1024;
/** Less than this leaves even a 3 KB/s link between two missed pings, so nobody watches it go. */
const UNWATCHED_BYTES = 64 * 1024;
const DRAIN_POLL_MS = 10;
const WATCH_POLL_MS = 250;

/**
 * Paces sends by the socket's own buffer, and reports each time some of it left. The reports go on
 * until the buffer is all but empty: on a slow link its last MiB takes a minute, which is longer
 * than two missed pings.
 */
function observeSocketOutput(ws: WebSocketLike): {
  send(data: Parameters<WebSocketLike["send"]>[0]): void | Promise<void>;
  onProgress(handler: () => void): () => void;
} {
  const handlers = new Set<() => void>();
  let waiting: { resolve(): void; reject(error: Error): void }[] = [];
  let buffered = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const readBuffered = () => {
    const remaining = ws.bufferedAmount ?? 0;
    const left = remaining < buffered;
    buffered = remaining;
    if (left) for (const handler of handlers) handler();
  };
  const watch = () => {
    clearTimeout(timer);
    timer = undefined;
    if (waiting.length === 0 && buffered <= UNWATCHED_BYTES) return;
    timer = setTimeout(poll, waiting.length > 0 ? DRAIN_POLL_MS : WATCH_POLL_MS);
  };
  const poll = () => {
    timer = undefined;
    const settled = waiting;
    if (ws.readyState !== 1) {
      waiting = [];
      for (const { reject } of settled) {
        reject(
          new DaemonConnectionError("WebSocket closed while draining", "DAEMON_CONNECTION_LOST"),
        );
      }
      return;
    }
    readBuffered();
    if (buffered <= MAX_BUFFERED_BYTES) {
      waiting = [];
      for (const { resolve } of settled) resolve();
    }
    watch();
  };

  return {
    send(data) {
      // What left since the last look would otherwise hide behind the bytes added now.
      if (timer) readBuffered();
      ws.send(data);
      buffered = ws.bufferedAmount ?? 0;
      if (buffered <= MAX_BUFFERED_BYTES) {
        if (!timer) watch();
        return;
      }
      return new Promise<void>((resolve, reject) => {
        waiting.push({ resolve, reject });
        // A later waiter leaves the timer alone, or steady sends would keep putting it off.
        if (waiting.length === 1) watch();
      });
    },
    onProgress(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };
}

export function createWebSocketTransportFactory(factory: WebSocketFactory): DaemonTransportFactory {
  return ({ url, headers, protocols }) => {
    const ws = factory(url, { headers, protocols });
    if ("binaryType" in ws) {
      try {
        ws.binaryType = "arraybuffer";
      } catch {
        // no-op
      }
    }
    const output = observeSocketOutput(ws);
    return {
      supportsDrain: factory.supportsDrain !== false,
      local: isLocalWebSocketUrl(url),
      send: (data) => {
        if (typeof ws.readyState === "number" && ws.readyState !== 1) {
          throw new DaemonConnectionError(
            `WebSocket not open (readyState=${ws.readyState})`,
            "DAEMON_CONNECTION_LOST",
          );
        }
        return output.send(data);
      },
      onSendProgress: output.onProgress,
      close: (code?: number, reason?: string) => {
        // Node's `ws` may emit an `error` when a connecting socket is closed before the
        // handshake completes. Keep a temporary no-op handler attached so cleanup during
        // connect timeouts does not crash the CLI with an unhandled error event.
        const suppressEarlyCloseError = bindTemporaryEarlyCloseErrorHandler(ws);
        try {
          ws.close(toSendableCloseCode(code), toSendableCloseReason(reason));
        } finally {
          if (typeof ws.on !== "function" && typeof ws.addEventListener !== "function") {
            suppressEarlyCloseError();
          }
        }
      },
      onOpen: (handler) => bindWsHandler(ws, "open", handler),
      onClose: (handler) => bindWsHandler(ws, "close", handler),
      onError: (handler) => bindWsHandler(ws, "error", handler),
      onMessage: (handler) => bindWsMessageHandler(ws, handler),
    };
  };
}

// WHATWG WebSocket.close throws for a code other than 1000 or 3000-4999 and for a
// reason over 123 UTF-8 bytes, and the throw leaves the socket open: the peer keeps
// streaming into a connection nobody reads. Browsers, Electron and Node's global
// WebSocket enforce this; Node's `ws` accepts more. Translate once here so callers
// keep their reasons and every runtime sends the same close frame.
const MAX_CLOSE_REASON_BYTES = 123;

function toSendableCloseCode(code: number | undefined): number {
  if (code === 1000 || (code !== undefined && code >= 3000 && code <= 4999)) return code;
  return 1000;
}

function toSendableCloseReason(reason: string | undefined): string | undefined {
  if (reason === undefined) return undefined;
  const encoder = new TextEncoder();
  if (encoder.encode(reason).byteLength <= MAX_CLOSE_REASON_BYTES) return reason;
  let truncated = "";
  let bytes = 0;
  for (const character of reason) {
    bytes += encoder.encode(character).byteLength;
    if (bytes > MAX_CLOSE_REASON_BYTES) break;
    truncated += character;
  }
  return truncated;
}

function bindWsMessageHandler(
  ws: WebSocketLike,
  handler: (data: unknown, isBinary: boolean) => void,
): () => void {
  const listener = (...args: unknown[]) => {
    const message = extractRelayMessage(
      args[0],
      typeof args[1] === "boolean" ? args[1] : undefined,
    );
    handler(message.data, message.isBinary);
  };
  return bindWsHandler(ws, "message", listener);
}

function bindTemporaryEarlyCloseErrorHandler(ws: WebSocketLike): () => void {
  const noop = () => {};

  if (typeof ws.addEventListener === "function") {
    ws.addEventListener("error", noop);
    const removeOnClose = bindWsHandler(ws, "close", () => {
      removeOnClose();
      if (typeof ws.removeEventListener === "function") {
        ws.removeEventListener("error", noop);
      }
    });
    return () => {
      removeOnClose();
      if (typeof ws.removeEventListener === "function") {
        ws.removeEventListener("error", noop);
      }
    };
  }

  if (typeof ws.on === "function") {
    ws.on("error", noop);
    const removeOnClose = bindWsHandler(ws, "close", () => {
      removeOnClose();
      if (typeof ws.off === "function") {
        ws.off("error", noop);
        return;
      }
      if (typeof ws.removeListener === "function") {
        ws.removeListener("error", noop);
      }
    });
    return () => {
      removeOnClose();
      if (typeof ws.off === "function") {
        ws.off("error", noop);
        return;
      }
      if (typeof ws.removeListener === "function") {
        ws.removeListener("error", noop);
      }
    };
  }

  return () => {};
}

export function bindWsHandler(
  ws: WebSocketLike,
  event: "open" | "close" | "error" | "message",
  handler: (...args: unknown[]) => void,
): () => void {
  if (typeof ws.addEventListener === "function") {
    ws.addEventListener(event, handler);
    return () => {
      if (typeof ws.removeEventListener === "function") {
        ws.removeEventListener(event, handler);
      }
    };
  }
  if (typeof ws.on === "function") {
    ws.on(event, handler);
    return () => {
      if (typeof ws.off === "function") {
        ws.off(event, handler);
        return;
      }
      if (typeof ws.removeListener === "function") {
        ws.removeListener(event, handler);
      }
    };
  }
  const prop = `on${event}`;
  const wsRecord = ws as unknown as Record<string, unknown>;
  const previous = wsRecord[prop];
  wsRecord[prop] = handler;
  return () => {
    if (wsRecord[prop] === handler) {
      wsRecord[prop] = previous ?? null;
    }
  };
}
