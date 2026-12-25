import { BACKGROUND_PIECE_BYTES, BackgroundWindow } from "./background-window.js";
import { HOST_ROUTE_OPCODE, decodeHostRouteFrame } from "./binary-frames/host-route.js";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "./websocket-message-limit.js";

export type TransportFrame = string | Uint8Array;

/** Host-supplied stateless per-frame byte transform (e.g. deflate-raw). */
export interface FrameCodec {
  readonly id: string;
  encode(input: Uint8Array): Uint8Array | Promise<Uint8Array>;
  decode(input: Uint8Array, maxOutputBytes: number): Uint8Array | Promise<Uint8Array>;
}

export const FRAME_CODEC_DEFLATE_RAW = "deflate-raw";
export const DEFAULT_FRAME_COMPRESSION_MIN_BYTES = 1024;

/** A malformed wire frame or codec decode violation, distinct from a consumer delivery failure. */
export class FrameTransportProtocolError extends Error {}

// Reserved outside the application binary opcode space. Version, kind, flags follow.
const OPCODE = 0x31;
const VERSION = 1;
const HEADER = 4;
const FLAG_START = 1;
const FLAG_END = 2;
const FLAG_ENCODED = 4;
/** A piece of bulky output. Other frames may arrive between its pieces; the peer confirms each. */
const FLAG_BACKGROUND = 8;
const VALID_FLAGS_MASK = FLAG_START | FLAG_END | FLAG_ENCODED | FLAG_BACKGROUND;
/** Confirms one background piece. A bare header: pieces are confirmed in the order they arrive. */
const KIND_RECEIPT = 2;
/** Says that a piece of a message arrived which is not whole yet. A bare header. */
const KIND_PROGRESS = 3;

/**
 * Deterministic codec selection: picks the first server-advertised codec ID
 * present in the local codec list so both peers always agree regardless of order.
 */
export function selectFrameCodec(
  serverCodecs: readonly string[] | undefined,
  localCodecs: readonly FrameCodec[] | undefined,
): FrameCodec | undefined {
  if (!serverCodecs?.length || !localCodecs?.length) return undefined;
  const byId = new Map<string, FrameCodec>();
  for (const codec of localCodecs) {
    if (!byId.has(codec.id)) byId.set(codec.id, codec);
  }
  for (const id of serverCodecs) {
    const match = byId.get(id);
    if (match) return match;
  }
  return undefined;
}

type AssembledFrame =
  | { encoded: false; frame: TransportFrame; wireBytes: number }
  | { encoded: true; kind: 0 | 1; data: Uint8Array; wireBytes: number };

/** A chunked message whose last chunk has not arrived. */
interface Assembly {
  data: Uint8Array;
  size: number;
  kind: 0 | 1;
  encoded: boolean;
}

interface BackgroundItem {
  frame: TransportFrame;
  byteLength: number;
  resolve(): void;
  reject(error: unknown): void;
}

/** Connection-scoped ordered framing and optional per-frame compression, above encryption. */
export class FrameTransport {
  enabled = false;
  /** The client reads background pieces. Without it a background send is an ordinary one. */
  background = false;
  /**
   * Tell the peer about each piece of a message that is not whole yet. A big message holds the ping
   * behind it for minutes on a slow link, and its bytes may wait where the peer's socket no longer
   * counts them, so this is its only proof that the link is alive.
   */
  reportsProgress = false;
  codec: FrameCodec | undefined;
  private assembly: Assembly | undefined;
  private backgroundAssembly: Assembly | undefined;
  private readonly backgroundQueue: BackgroundItem[] = [];
  private readonly backgroundWindow: BackgroundWindow;
  private backgroundBytes = 0;
  private wakeBackground: (() => void) | undefined;
  private closed = false;
  private pending: Promise<void> | undefined;
  private queuedBytes = 0;
  private activeBytes = 0;
  private receiveQueue: Promise<void> | undefined;
  private inboundQueuedBytes = 0;
  private readonly minCompressBytes: number;
  private readonly maxMessageBytes: number;

  constructor(
    private readonly io: {
      frameBytes: number;
      supportsDrain?: boolean;
      /** Without drain a message is still split up to this size; the socket must hold all of it. */
      unpacedChunkBytes?: number;
      /**
       * Throws when the socket has no room for a whole message now, because a half sent one ends the
       * connection. It keeps no room: other senders can still fill the socket between two pieces.
       */
      assertCapacity?: (bytes: number) => void;
      /** Writes are admitted synchronously in order; promises track only their drain. */
      supportsConcurrentWrites?: boolean;
      minCompressBytes?: number;
      maxMessageBytes?: number;
      now?: () => number;
      send: (frame: TransportFrame, waitForDrain: boolean) => void | Promise<void>;
      deliver: (frame: TransportFrame) => void;
      onActivity?: () => void;
      /** The peer has another piece of a message that is not whole yet. */
      onPieceArrived?: () => void;
      onFailure?: (error: unknown) => void;
      onProtocolError?: (error: FrameTransportProtocolError) => void;
    },
  ) {
    if (io.frameBytes <= HEADER) throw new Error("Invalid transport frame budget");
    this.minCompressBytes = io.minCompressBytes ?? DEFAULT_FRAME_COMPRESSION_MIN_BYTES;
    this.maxMessageBytes = io.maxMessageBytes ?? MAX_WEBSOCKET_MESSAGE_BYTES;
    this.backgroundWindow = new BackgroundWindow(io.now ?? Date.now);
  }

  /**
   * Bytes waiting behind the active write; physical buffering owns the active frame. Background
   * output is left out: it waits by design, and says nothing about whether the peer keeps up.
   */
  get queuedByteLength(): number {
    return this.queuedBytes - this.activeBytes;
  }
  get isWriting(): boolean {
    return this.pending !== undefined;
  }

  /**
   * `background` output keeps its order among itself, but every other frame may overtake it. It
   * resolves once its last piece is on the link.
   */
  send(
    frame: TransportFrame,
    options: { waitForDrain?: boolean; byteLength?: number; background?: boolean } = {},
  ): Promise<void> {
    const byteLength = options.byteLength ?? frameByteLength(frame);
    if (byteLength > this.maxMessageBytes) throw new Error("Logical message too large");
    if (this.closed) throw new Error("Transport closed");
    if (options.background && this.background) return this.queueBackground(frame, byteLength);
    const canChunk = this.canChunk(byteLength);
    const codec = this.codec;
    const shouldEncode =
      codec !== undefined && byteLength >= this.minCompressBytes && !routesEncodedFrame(frame);
    const willChunkRaw = !shouldEncode && canChunk && byteLength > this.io.frameBytes;
    let needsBarrier = willChunkRaw || !this.io.supportsConcurrentWrites;
    let started = false;

    const dispatchRaw = (rawFrame: TransportFrame, rawBytes?: Uint8Array): void | Promise<void> => {
      if (canChunk && byteLength > this.io.frameBytes) {
        needsBarrier = true;
        const bytes =
          rawBytes ??
          (typeof rawFrame === "string" ? new TextEncoder().encode(rawFrame) : rawFrame);
        return this.sendChunks(bytes, typeof rawFrame === "string", false);
      }
      return this.io.send(rawFrame, options.waitForDrain === true);
    };

    const dispatchEncoded = (
      encoded: Uint8Array,
      rawBytes: Uint8Array,
      isText: boolean,
    ): void | Promise<void> => {
      if (this.closed) throw new Error("Transport closed");
      if (encoded.byteLength + HEADER >= rawBytes.byteLength) {
        return dispatchRaw(frame, rawBytes);
      }
      if (HEADER + encoded.byteLength <= this.io.frameBytes || !canChunk) {
        const wire = new Uint8Array(HEADER + encoded.byteLength);
        wire.set([OPCODE, VERSION, isText ? 0 : 1, FLAG_START | FLAG_END | FLAG_ENCODED]);
        wire.set(encoded, HEADER);
        return this.io.send(wire, options.waitForDrain === true);
      }
      needsBarrier = true;
      return this.sendChunks(encoded, isText, true);
    };

    const write = (): void | Promise<void> => {
      if (this.closed) throw new Error("Transport closed");
      started = true;
      this.activeBytes += byteLength;
      // A synchronous rejection did not admit a frame. Only accepted writes can
      // fail the connection; queued admission failures still belong to their sender.
      if (!shouldEncode) {
        const result = dispatchRaw(frame);
        if (!result) return;
        return result.catch((error) => {
          this.fail(error);
          throw error;
        });
      }
      const isText = typeof frame === "string";
      const rawBytes = isText ? new TextEncoder().encode(frame) : frame;
      const encodedOrPromise = codec.encode(rawBytes);
      if (isPromiseLike(encodedOrPromise)) {
        needsBarrier = true;
        return encodedOrPromise.then((encodedBytes) => {
          const result = dispatchEncoded(encodedBytes, rawBytes, isText);
          if (!result) return;
          return result.catch((error) => {
            this.fail(error);
            throw error;
          });
        });
      }
      const result = dispatchEncoded(encodedOrPromise, rawBytes, isText);
      if (!result) return;
      return result.catch((error) => {
        this.fail(error);
        throw error;
      });
    };

    if (this.queuedBytes + byteLength > this.maxMessageBytes) {
      const error = new Error("Logical output queue exceeded its byte limit");
      this.fail(error);
      const rejected = Promise.reject<void>(error);
      void rejected.catch(() => {});
      return rejected;
    }
    this.queuedBytes += byteLength;
    let result: void | Promise<void>;
    try {
      if (this.pending) {
        needsBarrier = true;
        result = this.pending.then(write);
      } else {
        result = write();
      }
    } catch (error) {
      this.queuedBytes -= byteLength;
      if (started) this.activeBytes -= byteLength;
      throw error;
    }
    if (!result) {
      this.queuedBytes -= byteLength;
      if (started) this.activeBytes -= byteLength;
      return Promise.resolve();
    }
    const completion = Promise.resolve(result).finally(() => {
      this.queuedBytes -= byteLength;
      if (started) this.activeBytes -= byteLength;
    });
    // Ordinary writes already entered an ordered writer and can use its bounded
    // window. Chunk sequences and async encodes remain a barrier so frames never interleave.
    if (needsBarrier) {
      const tail = completion.then(
        () => undefined,
        () => undefined,
      );
      this.pending = tail;
      void tail.then(() => {
        if (this.pending === tail) this.pending = undefined;
        return undefined;
      });
    }
    return completion;
  }

  private canChunk(byteLength: number): boolean {
    if (!this.enabled) return false;
    return this.io.supportsDrain !== false || byteLength <= (this.io.unpacedChunkBytes ?? 0);
  }

  private queueBackground(frame: TransportFrame, byteLength: number): Promise<void> {
    if (this.backgroundBytes + byteLength > this.maxMessageBytes) {
      const error = new Error("Background output queue exceeded its byte limit");
      this.fail(error);
      return Promise.reject(error);
    }
    this.backgroundBytes += byteLength;
    const sent = new Promise<void>((resolve, reject) => {
      this.backgroundQueue.push({ frame, byteLength, resolve, reject });
    });
    if (this.backgroundQueue.length === 1) void this.drainBackground();
    return sent;
  }

  private async drainBackground(): Promise<void> {
    for (let item = this.backgroundQueue[0]; item; item = this.backgroundQueue[0]) {
      try {
        await this.sendPieces(item.frame, item.byteLength);
        item.resolve();
      } catch (error) {
        item.reject(error);
      }
      this.backgroundQueue.shift();
      this.backgroundBytes -= item.byteLength;
    }
  }

  private async sendPieces(frame: TransportFrame, byteLength: number): Promise<void> {
    const kind = typeof frame === "string" ? 0 : 1;
    let bytes = typeof frame === "string" ? new TextEncoder().encode(frame) : frame;
    let encodedBit = 0;
    if (this.codec && byteLength >= this.minCompressBytes && !routesEncodedFrame(frame)) {
      const encoded = await this.codec.encode(bytes);
      if (encoded.byteLength < bytes.byteLength) {
        bytes = encoded;
        encodedBit = FLAG_ENCODED;
      }
    }
    const capacity = Math.min(BACKGROUND_PIECE_BYTES, this.io.frameBytes) - HEADER;
    for (let offset = 0; offset < bytes.byteLength; offset += capacity) {
      const end = Math.min(bytes.byteLength, offset + capacity);
      const wire = new Uint8Array(HEADER + end - offset);
      wire.set([
        OPCODE,
        VERSION,
        kind,
        FLAG_BACKGROUND |
          encodedBit |
          (offset === 0 ? FLAG_START : 0) |
          (end === bytes.byteLength ? FLAG_END : 0),
      ]);
      wire.set(bytes.subarray(offset, end), HEADER);
      await this.waitForBackgroundTurn(wire.byteLength);
      this.backgroundWindow.sent(wire.byteLength);
      // The peer's receipt paces the next piece, so the write itself is not waited for.
      const written = this.io.send(wire, true);
      if (written) void written.catch((error) => this.fail(error));
    }
  }

  private async waitForBackgroundTurn(bytes: number): Promise<void> {
    for (;;) {
      if (this.closed) throw new Error("Transport closed");
      if (this.pending) await this.pending;
      else if (this.backgroundWindow.admits(bytes)) return;
      else
        await new Promise<void>((resolve) => {
          this.wakeBackground = resolve;
        });
    }
  }

  private resumeBackground(): void {
    this.wakeBackground?.();
    this.wakeBackground = undefined;
  }

  private sendChunks(bytes: Uint8Array, text: boolean, encoded: boolean): Promise<void> {
    const capacity = this.io.frameBytes - HEADER;
    const encodedBit = encoded ? FLAG_ENCODED : 0;
    const writeChunk = (offset: number) => {
      if (this.closed) throw new Error("Transport closed");
      const end = Math.min(bytes.byteLength, offset + capacity);
      const wire = new Uint8Array(HEADER + end - offset);
      wire.set([
        OPCODE,
        VERSION,
        text ? 0 : 1,
        (offset === 0 ? FLAG_START : 0) | (end === bytes.byteLength ? FLAG_END : 0) | encodedBit,
      ]);
      wire.set(bytes.subarray(offset, end), HEADER);
      return this.io.send(wire, true);
    };
    this.io.assertCapacity?.(bytes.byteLength);
    const first = writeChunk(0);
    return (async () => {
      await first;
      for (let offset = capacity; offset < bytes.byteLength; offset += capacity)
        await writeChunk(offset);
    })();
  }

  receive(frame: TransportFrame): void | Promise<void> {
    if (this.closed) return;
    let assembled: AssembledFrame | undefined;
    try {
      assembled = this.assemble(frame);
    } catch (error) {
      this.close();
      throw this.toProtocolError(error);
    }
    this.io.onActivity?.();
    if (isBackgroundPiece(frame)) void this.sendNote(KIND_RECEIPT);
    else if (this.reportsProgress && this.assembly && !assembled) void this.sendNote(KIND_PROGRESS);
    if (assembled === undefined) return;

    // Fast path: no async decode pending — preserve zero-overhead synchronous delivery.
    if (this.receiveQueue === undefined) {
      if (!assembled.encoded) {
        this.io.deliver(assembled.frame);
        return;
      }
      const codec = this.codec;
      if (!codec) {
        this.close();
        throw new FrameTransportProtocolError("Encoded frame received without negotiated codec");
      }
      let decodedOrPromise: Uint8Array | Promise<Uint8Array>;
      try {
        decodedOrPromise = codec.decode(assembled.data, this.maxMessageBytes);
      } catch (error) {
        this.close();
        throw this.toProtocolError(error);
      }
      if (!isPromiseLike(decodedOrPromise)) {
        let message: TransportFrame;
        try {
          message = this.finalizeDecoded(decodedOrPromise, assembled.kind);
        } catch (error) {
          this.close();
          throw this.toProtocolError(error);
        }
        this.io.deliver(message);
        return;
      }
      // Prevent unhandled rejection if enqueueInbound throws synchronously or before microtask runs.
      void decodedOrPromise.catch(() => {});
      return this.enqueueInbound(assembled.wireBytes, async () => {
        let message: TransportFrame;
        try {
          const decoded = await decodedOrPromise;
          if (this.closed) return;
          message = this.finalizeDecoded(decoded, assembled.kind);
        } catch (error) {
          this.failProtocolAsync(error);
          return;
        }
        if (!this.closed) this.io.deliver(message);
      });
    }

    // Strict FIFO ordering while an earlier async decode is still running.
    const item = assembled;
    const codec = item.encoded ? this.codec : undefined;
    return this.enqueueInbound(item.wireBytes, async () => {
      if (this.closed) return;
      if (!item.encoded) {
        this.io.deliver(item.frame);
        return;
      }
      let message: TransportFrame;
      try {
        if (!codec) throw new Error("Encoded frame received without negotiated codec");
        const decoded = await codec.decode(item.data, this.maxMessageBytes);
        if (this.closed) return;
        message = this.finalizeDecoded(decoded, item.kind);
      } catch (error) {
        this.failProtocolAsync(error);
        return;
      }
      if (!this.closed) this.io.deliver(message);
    });
  }

  private async sendNote(kind: typeof KIND_RECEIPT | typeof KIND_PROGRESS): Promise<void> {
    try {
      await this.io.send(new Uint8Array([OPCODE, VERSION, kind, 0]), false);
    } catch {
      // A lost link takes the sender with it, and the socket reports its own close.
    }
  }

  /**
   * Wait until every frame received so far has been delivered. Call it before `close()` to
   * keep frames the peer sent before it went away; `close()` drops frames still decoding.
   */
  flushInbound(): Promise<void> {
    return this.receiveQueue ?? Promise.resolve();
  }

  private enqueueInbound(wireBytes: number, run: () => Promise<void>): Promise<void> {
    if (this.inboundQueuedBytes + wireBytes > this.maxMessageBytes) {
      this.close();
      throw new FrameTransportProtocolError("Inbound decode queue exceeded its byte limit");
    }
    this.inboundQueuedBytes += wireBytes;
    const prev = this.receiveQueue ?? Promise.resolve();
    // The frame's own completion carries a deliver() failure to the caller, as a
    // synchronous receive() would throw it; the queue itself keeps going.
    const completion = prev.then(run);
    const next = completion
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.inboundQueuedBytes -= wireBytes;
        if (this.receiveQueue === next) this.receiveQueue = undefined;
      });
    this.receiveQueue = next;
    return completion;
  }

  private finalizeDecoded(decoded: Uint8Array, kind: 0 | 1): TransportFrame {
    if (decoded.byteLength > this.maxMessageBytes) {
      throw new Error(`Decoded frame exceeded max size (${this.maxMessageBytes} bytes)`);
    }
    return kind === 0 ? new TextDecoder("utf-8", { fatal: true }).decode(decoded) : decoded;
  }

  private toProtocolError(error: unknown): FrameTransportProtocolError {
    if (error instanceof FrameTransportProtocolError) return error;
    return new FrameTransportProtocolError(error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }

  private failProtocolAsync(error: unknown): void {
    if (this.closed) return;
    this.close();
    const protocolError = this.toProtocolError(error);
    this.io.onProtocolError?.(protocolError);
  }

  private parseEnvelopeHeader(frame: Uint8Array): {
    kind: 0 | 1;
    start: boolean;
    end: boolean;
    encoded: boolean;
    background: boolean;
  } {
    if (
      frame.length <= HEADER ||
      frame[1] !== VERSION ||
      frame[2]! > 1 ||
      (frame[3]! & ~VALID_FLAGS_MASK) !== 0
    ) {
      throw new Error("Invalid chunk header");
    }
    const kind = frame[2] as 0 | 1;
    const flags = frame[3]!;
    const start = (flags & FLAG_START) !== 0;
    const end = (flags & FLAG_END) !== 0;
    const encoded = (flags & FLAG_ENCODED) !== 0;
    const background = (flags & FLAG_BACKGROUND) !== 0;
    if (background && !this.background) throw new Error("Invalid chunk header");
    if (encoded && !this.codec) {
      throw new Error("Encoded frame received without negotiated codec");
    }
    if ((!encoded || !(start && end)) && !this.enabled) {
      throw new Error("Invalid chunk header");
    }
    const open = background ? this.backgroundAssembly : this.assembly;
    if (start === (open !== undefined)) throw new Error("Invalid chunk sequence");
    return { kind, start, end, encoded, background };
  }

  private appendAssemblyChunk(assembly: Assembly, payload: Uint8Array): void {
    const filled = assembly.size;
    assembly.size += payload.byteLength;
    if (assembly.size > this.maxMessageBytes) throw new Error("Logical message too large");
    if (assembly.data.byteLength < assembly.size) {
      const capacity = Math.min(
        this.maxMessageBytes,
        Math.max(assembly.size, assembly.data.byteLength * 2, 16384),
      );
      const grown = new Uint8Array(capacity);
      grown.set(assembly.data.subarray(0, filled));
      assembly.data = grown;
    }
    assembly.data.set(payload, filled);
  }

  private assemble(frame: TransportFrame): AssembledFrame | undefined {
    if (typeof frame === "string" || frame[0] !== OPCODE) {
      if (this.assembly) throw new Error("Interrupted chunked message");
      return { encoded: false, frame, wireBytes: frameByteLength(frame) };
    }
    if (frame.byteLength === HEADER && this.acceptNote(frame[2]!)) return;
    const { kind, start, end, encoded, background } = this.parseEnvelopeHeader(frame);
    const payload = frame.subarray(HEADER);

    // Fast path for a single-frame encoded message: avoid temporary growth buffer copy.
    if (start && end && encoded) {
      if (payload.byteLength > this.maxMessageBytes) throw new Error("Logical message too large");
      return { encoded: true, kind, data: payload, wireBytes: payload.byteLength };
    }

    const open = background ? this.backgroundAssembly : this.assembly;
    const assembly = open ?? { data: new Uint8Array(0), size: 0, kind, encoded };
    if (kind !== assembly.kind) throw new Error("Chunk kind changed");
    if (encoded !== assembly.encoded) throw new Error("Chunk encoding changed");

    this.appendAssemblyChunk(assembly, payload);
    const next = end ? undefined : assembly;
    if (background) this.backgroundAssembly = next;
    else this.assembly = next;
    return end ? this.finishAssembly(assembly) : undefined;
  }

  /** Whether the peer sends this kind of note. That it came is all a progress note says. */
  private acceptNote(kind: number): boolean {
    if (kind === KIND_PROGRESS) {
      if (this.enabled) this.io.onPieceArrived?.();
      return this.enabled;
    }
    if (kind !== KIND_RECEIPT || !this.background) return false;
    if (!this.backgroundWindow.confirm()) throw new Error("Unexpected receipt");
    this.resumeBackground();
    return true;
  }

  private finishAssembly({ data: buffer, size, kind, encoded }: Assembly): AssembledFrame {
    const data = buffer.subarray(0, size);
    if (encoded) {
      return { encoded: true, kind, data: data.slice(), wireBytes: data.byteLength };
    }
    const decodedFrame: TransportFrame =
      kind === 0 ? new TextDecoder("utf-8", { fatal: true }).decode(data) : data.slice();
    return { encoded: false, frame: decodedFrame, wireBytes: data.byteLength };
  }

  private fail(error: unknown): void {
    if (this.closed) return;
    this.close();
    this.io.onFailure?.(error);
  }

  /** Also rejects background output that never got its turn; its receipts stopped coming. */
  close(): void {
    this.closed = true;
    this.enabled = false;
    this.codec = undefined;
    this.assembly = undefined;
    this.backgroundAssembly = undefined;
    this.resumeBackground();
  }
}

function isBackgroundPiece(frame: TransportFrame): boolean {
  return (
    typeof frame !== "string" &&
    frame[0] === OPCODE &&
    frame[2] !== KIND_RECEIPT &&
    (frame[3]! & FLAG_BACKGROUND) !== 0
  );
}

/** A routed host frame whose enclosed frame its origin transport already compressed. */
function routesEncodedFrame(frame: TransportFrame): boolean {
  if (typeof frame === "string" || frame[0] !== HOST_ROUTE_OPCODE) return false;
  const enclosed = decodeHostRouteFrame(frame)?.payload;
  return (
    enclosed !== undefined &&
    enclosed.byteLength > HEADER &&
    enclosed[0] === OPCODE &&
    enclosed[1] === VERSION &&
    (enclosed[3]! & FLAG_ENCODED) !== 0
  );
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function frameByteLength(frame: TransportFrame): number {
  if (typeof frame !== "string") return frame.byteLength;
  let bytes = 0;
  for (let index = 0; index < frame.length; index++) {
    const code = frame.charCodeAt(index);
    if (code <= 0x7f) bytes++;
    else if (code <= 0x7ff) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      frame.charCodeAt(index + 1) >= 0xdc00 &&
      frame.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}
