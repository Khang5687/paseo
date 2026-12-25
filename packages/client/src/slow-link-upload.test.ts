import { EventEmitter } from "node:events";
import { FrameTransport, type TransportFrame } from "@getpaseo/protocol/frame-transport";
import {
  asUint8Array,
  decodeFileTransferFrame,
  FileTransferOpcode,
} from "@getpaseo/protocol/binary-frames/index";
import {
  assert as assertProperty,
  asyncProperty,
  boolean,
  integer,
  record as recordOf,
} from "fast-check";
import { afterEach, expect, test, vi } from "vitest";
import { DaemonClient } from "./daemon-client.js";
import type { WebSocketLike } from "./daemon-client-transport-types.js";
import {
  createWebSocketTransportFactory,
  nativeWebSocketFactory,
} from "./daemon-client-websocket-transport.js";

const KIB = 1024;
const TICK_MS = 250;
/** What the daemon allows between two whole frames before it drops a connection. */
const DAEMON_LEASE_MS = 45_000;

interface Link {
  /** A phone's socket never says what it still holds. */
  phone: boolean;
  /** Bytes the kernel, an SSH tunnel or a relay take off the socket at once, unseen by it. */
  hiddenKib: number;
  kibPerSecond: number;
}

/** A socket on a slow uplink, with the daemon at the far end of it. */
class SlowUplink extends EventEmitter {
  readyState = 0;
  bytesPerSecond: number;
  arrivedFileBytes = 0;
  arrivedMessage = "";
  readonly closes: string[] = [];
  private readonly queue: { data: string | Uint8Array; end: number }[] = [];
  private sentBytes = 0;
  private arrivedBytes = 0;
  private arrivedFramesEnd = 0;
  private lastFrameAt = Date.now();
  private daemonGaveUp = false;
  private readonly network = setInterval(() => this.tick(), TICK_MS);
  private readonly daemon = new FrameTransport({
    frameBytes: 64 * KIB,
    send: () => {},
    deliver: (frame) => this.answer(frame),
  });

  constructor(private readonly link: Link) {
    super();
    this.bytesPerSecond = link.kibPerSecond * KIB;
    this.daemon.enabled = true;
  }

  /** Like Node's socket: a frame counts until the last byte of it has left. */
  get bufferedAmount(): number | undefined {
    if (this.link.phone) return undefined;
    const taken = this.arrivedBytes + this.link.hiddenKib * KIB;
    const first = this.queue.findIndex(({ end }) => end > taken);
    if (first === -1) return 0;
    return this.sentBytes - (first === 0 ? this.arrivedFramesEnd : this.queue[first - 1]!.end);
  }

  open(): void {
    this.readyState = 1;
    this.emit("open");
    this.say({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "srv_slow_uplink",
        features: { binaryChunkingV1: true },
        hostname: null,
        version: null,
      },
    });
  }

  send(data: string | Uint8Array | ArrayBuffer): void {
    const frame = typeof data === "string" ? data : asUint8Array(data)!;
    this.sentBytes += typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;
    this.queue.push({ data: frame, end: this.sentBytes });
  }

  close(_code?: number, reason?: string): void {
    this.closes.push(reason ?? "");
    this.readyState = 3;
    clearInterval(this.network);
  }

  private say(message: unknown): void {
    this.emit("message", JSON.stringify({ type: "session", message }), false);
  }

  private tick(): void {
    if (Date.now() - this.lastFrameAt > DAEMON_LEASE_MS) this.daemonGaveUp = true;
    // Without a signal the client does not hear of it either.
    if (this.bytesPerSecond === 0) return;
    if (this.daemonGaveUp) {
      this.close(1006, "the daemon gave up");
      this.emit("close", 1006, "");
      return;
    }
    this.arrivedBytes = Math.min(
      this.sentBytes,
      this.arrivedBytes + (this.bytesPerSecond * TICK_MS) / 1000,
    );
    while (this.queue[0] && this.queue[0].end <= this.arrivedBytes) {
      this.lastFrameAt = Date.now();
      const { data, end } = this.queue.shift()!;
      this.arrivedFramesEnd = end;
      void this.daemon.receive(data);
    }
  }

  private answer(frame: TransportFrame): void {
    if (typeof frame !== "string") {
      const part = decodeFileTransferFrame(frame);
      if (part?.opcode === FileTransferOpcode.FileChunk) {
        this.arrivedFileBytes += part.payload.byteLength;
      }
      if (part?.opcode === FileTransferOpcode.FileEnd) {
        const file = {
          type: "uploaded_file",
          id: "upload",
          fileName: "photo.jpg",
          mimeType: "image/jpeg",
          size: this.arrivedFileBytes,
          path: "/tmp/photo.jpg",
        };
        this.say({
          type: "file.upload.response",
          payload: { requestId: part.requestId, file, error: null },
        });
      }
      return;
    }
    const { type, message } = JSON.parse(frame);
    if (type === "ping") this.emit("message", JSON.stringify({ type: "pong" }), false);
    if (message?.type === "send_agent_message_request") this.arrivedMessage = message.text;
    if (message?.type === "ping") {
      const now = Date.now();
      const payload = { requestId: message.requestId, serverReceivedAt: now, serverSentAt: now };
      this.say({ type: "pong", payload });
    }
  }
}

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.useRealTimers();
});

async function connectOver(link: Link): Promise<{ client: DaemonClient; uplink: SlowUplink }> {
  const uplink = new SlowUplink(link);
  const openSocket = () => uplink as unknown as WebSocketLike;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_slow_uplink",
    reconnect: { enabled: false },
    transportFactory: createWebSocketTransportFactory(
      link.phone
        ? Object.assign(openSocket, { supportsDrain: nativeWebSocketFactory.supportsDrain })
        : openSocket,
    ),
  });
  clients.push(client);
  const connecting = client.connect();
  uplink.open();
  await connecting;
  return { client, uplink };
}

function useSlowLinkClock(): void {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
  });
}

const anyLink = recordOf({
  phone: boolean(),
  hiddenKib: integer({ min: 0, max: 4 * KIB }),
  // At 16 KiB/s a megabyte takes a minute, longer than two missed pings.
  kibPerSecond: integer({ min: 16, max: 128 }),
});
const anySizeKib = integer({ min: 1, max: 2 * KIB });

/** Lets the link run, with one moment without signal, for as long as `kib` needs plus a little. */
async function letThrough(uplink: SlowUplink, kib: number, stall: { at: number; seconds: number }) {
  const speed = uplink.bytesPerSecond;
  await vi.advanceTimersByTimeAsync(stall.at * 1000);
  uplink.bytesPerSecond = 0;
  await vi.advanceTimersByTimeAsync(stall.seconds * 1000);
  uplink.bytesPerSecond = speed;
  await vi.advanceTimersByTimeAsync((kib * KIB * 1000) / speed + 10_000);
}

const anyStall = recordOf({
  at: integer({ min: 0, max: 60 }),
  seconds: integer({ min: 0, max: 20 }),
});

test("rule: a file arrives whole over a slow link, from a computer and from a phone", async () => {
  useSlowLinkClock();
  await assertProperty(
    asyncProperty(anyLink, anySizeKib, anyStall, async (link, sizeKib, stall) => {
      const { client, uplink } = await connectOver(link);
      const answers: unknown[] = [];
      void client
        .uploadFile({
          fileName: "photo.jpg",
          mimeType: "image/jpeg",
          bytes: new Uint8Array(sizeKib * KIB),
        })
        .then(({ file }) => answers.push(file?.size))
        .catch((error: Error) => answers.push(error.message));

      await letThrough(uplink, sizeKib, stall);

      expect(uplink.closes).toEqual([]);
      expect(answers).toEqual([sizeKib * KIB]);
      await client.close();
    }),
    { numRuns: 50 },
  );
});

test("rule: a big message arrives whole over a slow link", async () => {
  useSlowLinkClock();
  await assertProperty(
    asyncProperty(anyLink, anySizeKib, anyStall, async (link, sizeKib, stall) => {
      // Unlike a file, one message gets no answers on its way, so only bytes the socket still
      // counts prove the link alive: a phone's socket counts none, and the kernel takes a few.
      const { client, uplink } = await connectOver({
        ...link,
        phone: false,
        hiddenKib: link.hiddenKib % 128,
      });
      const text = "x".repeat(sizeKib * KIB);
      void client.sendAgentMessage("agent", text).catch(() => {});

      await letThrough(uplink, sizeKib, stall);

      expect(uplink.closes).toEqual([]);
      expect(uplink.arrivedMessage.length).toBe(text.length);
      await client.close();
    }),
    { numRuns: 50 },
  );
});

test("rule: a link that dies during an upload is noticed within 70 seconds", async () => {
  useSlowLinkClock();
  await assertProperty(
    asyncProperty(anyLink, integer({ min: 0, max: 60 }), async (link, diesAfterSeconds) => {
      const { client, uplink } = await connectOver(link);
      const sizeKib = link.kibPerSecond * (diesAfterSeconds + 1);
      let failed = false;
      void client
        .uploadFile({
          fileName: "photo.jpg",
          mimeType: "image/jpeg",
          bytes: new Uint8Array(sizeKib * KIB),
        })
        .catch(() => (failed = true));
      await vi.advanceTimersByTimeAsync(diesAfterSeconds * 1000);
      uplink.bytesPerSecond = 0;

      // The check that runs right now may still count as alive (15 s). Then two missed ones: 50 s.
      await vi.advanceTimersByTimeAsync(70_000);

      expect(uplink.closes).toHaveLength(1);
      expect(client.getConnectionState()).toMatchObject({ status: "disconnected" });
      expect(failed).toBe(true);
      await client.close();
    }),
    { numRuns: 50 },
  );
});

test("a 3 MiB file at 20 KiB/s does not cut off its own connection", async () => {
  useSlowLinkClock();
  const { client, uplink } = await connectOver({ phone: false, hiddenKib: 0, kibPerSecond: 20 });
  const sizeKib = 3 * KIB;
  const upload = client.uploadFile({
    fileName: "photo.jpg",
    mimeType: "image/jpeg",
    bytes: new Uint8Array(sizeKib * KIB),
  });

  await letThrough(uplink, sizeKib, { at: 0, seconds: 0 });

  expect(uplink.closes).toEqual([]);
  await expect(upload).resolves.toMatchObject({ file: { size: sizeKib * KIB }, error: null });
});
