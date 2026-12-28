import { requireOptionalNativeModule } from "expo-modules-core";

/** One connection's request: the request line and headers, as they came. */
export interface LoopbackRequest {
  id: number;
  head: string;
}

/**
 * A listener on 127.0.0.1 for the phone's own media player. It accepts connections, reads one
 * request from each and writes what JavaScript gives it; it knows nothing about files or HTTP
 * answers. Its user is src/media-stream/address.ts, and docs/media-streaming.md says why it exists.
 */
export interface PaseoLoopback {
  addListener(event: "onRequest", listener: (request: LoopbackRequest) => void): unknown;
  /**
   * Starts listening, or keeps the listener that runs, and answers its port. With `restart` it
   * listens anew on the same port, for when the system took the old socket away.
   */
  start(restart: boolean): Promise<number>;
  /** Answers true when the connection took the bytes, false when it is closed. */
  send(id: number, bytes: Uint8Array): Promise<boolean>;
  /** Closes the connection once everything sent has gone out. */
  end(id: number): void;
  /** Closes the listener and every connection. */
  stop(): void;
}

/** Null on web and in a native binary built before the module. */
export const paseoLoopback = requireOptionalNativeModule<PaseoLoopback>("PaseoLoopback");
