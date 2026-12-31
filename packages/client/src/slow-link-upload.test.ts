import { EventEmitter } from "node:events";
import { FrameTransport, type TransportFrame } from "@getpaseo/protocol/frame-transport";
import {
  asUint8Array,
  decodeFileTransferFrame,
  FileTransferOpcode,
} from "@getpaseo/protocol/binary-frames/index";
import { MAX_RELAY_WEBSOCKET_MESSAGE_BYTES } from "@getpaseo/protocol/websocket-message-limit";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constant,
  constantFrom,
  integer,
  oneof,
  record as recordOf,
} from "fast-check";
import { afterEach, expect, test, vi } from "vitest";
import { DaemonClient } from "./daemon-client.js";
import type { DaemonTransportFactory, WebSocketLike } from "./daemon-client-transport-types.js";
import {
  createWebSocketTransportFactory,
  nativeWebSocketFactory,
} from "./daemon-client-websocket-transport.js";

const KIB = 1024;
const TICK_MS = 250;
/** What the daemon allows between two whole frames before it drops a connection. */
const DAEMON_LEASE_MS = 45_000;
/** Android's OkHttp closes a socket (1001) when more than this waits in it. */
const PHONE_SOCKET_BYTES = 16 * KIB * KIB;

interface Link {
  /** A phone's socket never says what it still holds. */
  phone: boolean;
  /** Bytes the kernel, an SSH tunnel or a relay take off the socket at once, unseen by it. */
  hiddenKib: number;
  kibPerSecond: number;
  /** A daemon that does not say that a piece arrived. */
  oldDaemon?: boolean;
}

interface Picture {
  data: string;
  mimeType: string;
}

/** A socket on a slow uplink, with the daemon at the far end of it. */
class SlowUplink extends EventEmitter {
  readyState = 0;
  bytesPerSecond: number;
  arrivedFileBytes = 0;
  arrivedMessage = "";
  arrivedPictureBytes = 0;
  /** A daemon that hangs takes a request and never says what became of it. */
  hangs = false;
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
    send: (note) => void this.emit("message", note, true),
    deliver: (frame) => this.answer(frame),
  });

  constructor(private readonly link: Link) {
    super();
    this.bytesPerSecond = link.kibPerSecond * KIB;
    this.daemon.enabled = true;
    this.daemon.reportsProgress = !link.oldDaemon;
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
        features: { binaryChunkingV1: true, providerSwitching: true, creationLifecycle: true },
        hostname: null,
        version: null,
      },
    });
  }

  send(data: string | Uint8Array | ArrayBuffer): void {
    const frame = typeof data === "string" ? data : asUint8Array(data)!;
    this.sentBytes += typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;
    this.queue.push({ data: frame, end: this.sentBytes });
    if (this.link.phone && this.sentBytes - this.arrivedBytes > PHONE_SOCKET_BYTES) {
      this.close(1001, "the socket holds too much");
      this.emit("close", 1001, "");
    }
  }

  close(_code?: number, reason?: string): void {
    this.closes.push(reason ?? "");
    this.readyState = 3;
    clearInterval(this.network);
  }

  private say(message: unknown): void {
    this.emit("message", JSON.stringify({ type: "session", message }), false);
  }

  private accept({ type, requestId }: { type: string; requestId: string }): void {
    const answer = PICTURE_ANSWERS[type]!;
    this.say({ type: answer.type, payload: { ...answer.payload, requestId, error: null } });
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
      if (part?.opcode === FileTransferOpcode.FileEnd && !this.hangs) {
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
    const images = message?.images ?? message?.agent?.images ?? [];
    for (const image of images) this.arrivedPictureBytes += image.data.length;
    if (images.length > 0 && !this.hangs) this.accept(message);
    if (message?.type === "ping") {
      const now = Date.now();
      const payload = { requestId: message.requestId, serverReceivedAt: now, serverSentAt: now };
      this.say({ type: "pong", payload });
    }
  }
}

const PICTURE_ANSWERS: Record<string, { type: string; payload: Record<string, unknown> }> = {
  send_agent_message_request: {
    type: "send_agent_message_response",
    payload: { agentId: "agent", accepted: true },
  },
  "agent.provider.switch.request": {
    type: "agent.provider.switch.response",
    payload: { agentId: "agent", accepted: true },
  },
  "workspace.create.request": {
    type: "workspace.create.response",
    payload: { workspace: null, setupTerminalId: null },
  },
};

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.useRealTimers();
});

async function connectOver(
  link: Link,
  through: (factory: DaemonTransportFactory) => DaemonTransportFactory = (factory) => factory,
): Promise<{ client: DaemonClient; uplink: SlowUplink }> {
  const uplink = new SlowUplink(link);
  const openSocket = () => uplink as unknown as WebSocketLike;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_slow_uplink",
    reconnect: { enabled: false },
    transportFactory: through(
      createWebSocketTransportFactory(
        link.phone
          ? Object.assign(openSocket, { supportsDrain: nativeWebSocketFactory.supportsDrain })
          : openSocket,
      ),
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

const linkUpTo = (kibPerSecond: number) =>
  recordOf({
    phone: boolean(),
    hiddenKib: integer({ min: 0, max: 4 * KIB }),
    // At 16 KiB/s a megabyte takes a minute, longer than two missed pings.
    kibPerSecond: integer({ min: 16, max: kibPerSecond }),
  });
const anyLink = linkUpTo(128);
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
      expect(client.isUploading).toBe(false);
      void client
        .uploadFile({
          fileName: "photo.jpg",
          mimeType: "image/jpeg",
          bytes: new Uint8Array(sizeKib * KIB),
        })
        .then(({ file }) => answers.push(file?.size))
        .catch((error: Error) => answers.push(error.message));
      expect(client.isUploading).toBe(true);

      await letThrough(uplink, sizeKib, stall);

      expect(uplink.closes).toEqual([]);
      expect(answers).toEqual([sizeKib * KIB]);
      expect(client.isUploading).toBe(false);
      await client.close();
    }),
    { numRuns: 50 },
  );
});

test("rule: a file upload that fails is over, so the app may change its route again", async () => {
  useSlowLinkClock();
  const anyEnd = recordOf({
    linkLost: boolean(),
    afterSeconds: integer({ min: 0, max: 200 }),
  });
  await assertProperty(
    asyncProperty(anyLink, anySizeKib, anyEnd, async (link, sizeKib, end) => {
      const { client, uplink } = await connectOver(link);
      uplink.hangs = true;
      const bytes = new Uint8Array(sizeKib * KIB);
      const outcomes: string[] = [];
      void client.uploadFile({ fileName: "photo.jpg", mimeType: "image/jpeg", bytes }).then(
        () => outcomes.push("sent"),
        () => outcomes.push("failed"),
      );
      expect(client.isUploading).toBe(true);

      if (end.linkLost) {
        await vi.advanceTimersByTimeAsync(end.afterSeconds * 1000);
        uplink.close(1006, "lost");
        uplink.emit("close", 1006, "");
      }
      await letThrough(uplink, sizeKib, { at: 0, seconds: 0 });
      // The daemon has 60 seconds from the last piece to answer.
      await vi.advanceTimersByTimeAsync(70_000);

      expect(outcomes).toEqual(["failed"]);
      expect(client.isUploading).toBe(false);
      await client.close();
    }),
    { numRuns: 50 },
  );
});

test("rule: a big message arrives whole over a slow link, from a computer and from a phone", async () => {
  useSlowLinkClock();
  await assertProperty(
    asyncProperty(anyLink, anySizeKib, anyStall, async (link, sizeKib, stall) => {
      const { client, uplink } = await connectOver(link);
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

/** An old daemon says nothing, so the socket itself has to show that the bytes leave. */
const anyOldDaemonLink = recordOf({
  phone: constant(false),
  oldDaemon: constant(true),
  hiddenKib: integer({ min: 0, max: 512 }),
  kibPerSecond: integer({ min: 16, max: 32 }),
});

const anyPictures = recordOf({
  link: oneof(linkUpTo(32), anyOldDaemonLink),
  // Up to six minutes at 16 KiB/s; the phone's pieces stay under the size it still splits.
  kib: oneof(integer({ min: 1, max: 6 * KIB }), integer({ min: 5 * KIB, max: 6 * KIB })),
  count: integer({ min: 1, max: 4 }),
  request: constantFrom("message", "provider switch", "new workspace"),
});

function requestWith(client: DaemonClient, request: string, images: Picture[]): Promise<unknown> {
  if (request === "message") return client.sendAgentMessage("agent", "look", { images });
  if (request === "provider switch") {
    const options = { provider: "codex", text: "look", images };
    return client.switchAgentProviderAndSendLegacy("agent", options);
  }
  return client.createWorkspace({
    source: { kind: "directory", path: "/tmp" },
    agent: { provider: "codex", cwd: "/tmp", initialPrompt: "look", images },
  });
}

/** Sends pictures over the link and keeps what came of it. */
async function sendPictures(input: { link: Link; kib: number; count: number; request: string }) {
  const { client, uplink } = await connectOver(input.link);
  const picture = { data: "A".repeat((input.kib * KIB) / input.count), mimeType: "image/png" };
  const images = Array.from({ length: input.count }, () => picture);
  const result = { outcome: "" };
  void requestWith(client, input.request, images).then(
    () => (result.outcome = "sent"),
    (error: Error) => (result.outcome = error.message),
  );
  return { client, uplink, images, result };
}

test("rule: pictures that are still arriving are not reported as failed, however slow the link", async () => {
  useSlowLinkClock();
  await assertProperty(
    asyncProperty(anyPictures, anyStall, async (input, stall) => {
      const { client, uplink, images, result } = await sendPictures(input);
      expect(client.isUploading).toBe(true);

      await letThrough(uplink, input.kib, stall);

      expect(uplink.closes).toEqual([]);
      expect(uplink.arrivedPictureBytes).toBe(images.length * images[0]!.data.length);
      expect(result.outcome).toBe("sent");
      expect(client.isUploading).toBe(false);
      await client.close();
    }),
    { numRuns: 30 },
  );
}, 60_000);

test("rule: pictures a daemon took and never answers are reported once their deadline is over", async () => {
  useSlowLinkClock();
  await assertProperty(
    asyncProperty(anyPictures, async (input) => {
      const { client, uplink, result } = await sendPictures(input);
      uplink.hangs = true;
      await letThrough(uplink, input.kib, { at: 0, seconds: 0 });

      // Counted from the last piece, or 1 Mbit/s for all of them when that is later.
      await vi.advanceTimersByTimeAsync(210_000);

      // A new workspace may take any time, so it has no deadline.
      const waits = input.request === "new workspace";
      expect(result.outcome).toMatch(waits ? /^$/ : /^No response to /);
      expect(client.isUploading).toBe(waits);
      await client.close();
    }),
    { numRuns: 30 },
  );
}, 60_000);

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

/** What the encrypted channel through the relay does with a frame the relay would not take. */
const throughRelay =
  (factory: DaemonTransportFactory): DaemonTransportFactory =>
  (options) => {
    const transport = factory(options);
    return {
      ...transport,
      maxFrameBytes: MAX_RELAY_WEBSOCKET_MESSAGE_BYTES,
      send: (data) => {
        const bytes = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
        if (bytes > MAX_RELAY_WEBSOCKET_MESSAGE_BYTES) throw new Error("too large for the relay");
        return transport.send(data);
      },
    };
  };

test("a message too big for the relay is refused on a phone and leaves the link up", async () => {
  useSlowLinkClock();
  const { client, uplink } = await connectOver(
    { phone: true, hiddenKib: 0, kibPerSecond: 8 * KIB },
    throughRelay,
  );

  const text = "x".repeat(MAX_RELAY_WEBSOCKET_MESSAGE_BYTES + 1);
  await expect(client.sendAgentMessage("agent", text)).rejects.toThrow("too large for the relay");

  void client.sendAgentMessage("agent", "a small one").catch(() => {});
  await vi.advanceTimersByTimeAsync(1000);
  expect(uplink.closes).toEqual([]);
  expect(uplink.arrivedMessage).toBe("a small one");
});

/** A socket that counts like Node's: a frame leaves its buffer all at once. */
class DrainingSocket {
  readyState = 1;
  bufferedAmount = 0;
  private readonly frames: number[] = [];
  private bytesOfFirstFrameGone = 0;

  constructor(private readonly bytesPerMs: number) {}

  send(data: string | Uint8Array | ArrayBuffer): void {
    const bytes = (data as Uint8Array).byteLength;
    this.frames.push(bytes);
    this.bufferedAmount += bytes;
  }

  drainOneMs(): void {
    this.bytesOfFirstFrameGone += this.bytesPerMs;
    while (this.frames[0] !== undefined && this.frames[0] <= this.bytesOfFirstFrameGone) {
      this.bufferedAmount -= this.frames[0];
      this.bytesOfFirstFrameGone -= this.frames.shift()!;
    }
    if (this.frames.length === 0) this.bytesOfFirstFrameGone = 0;
  }

  close(): void {}
}

const ROOM_BYTES = 1024 * KIB;
/** Less than this may leave unseen. */
const UNSEEN_BYTES = 64 * KIB;
/** A waiting send is looked at every 10 ms, a buffer nobody waits for every 250 ms. */
const LOOK_FOR_ROOM_MS = 10;
const NOTICED_WITHIN_MS = 260;

const anySends = array(
  recordOf({
    kib: integer({ min: 1, max: 2 * KIB }),
    everyMs: oneof(integer({ min: 1, max: 9 }), integer({ min: 10, max: 300 })),
    times: integer({ min: 1, max: 20 }),
  }),
  { minLength: 1, maxLength: 3 },
);

test("rule: what leaves the socket is noticed and a waiting send gets its answer, whatever else is sent", async () => {
  useSlowLinkClock();
  await assertProperty(
    // From 1 KiB per ms, a home uplink, to 512, a daemon on this machine.
    asyncProperty(integer({ min: 0, max: 9 }), anySends, async (speed, sends) => {
      const socket = new DrainingSocket(2 ** speed * KIB);
      const transport = createWebSocketTransportFactory(() => socket as unknown as WebSocketLike)({
        url: "ws://test",
      });
      let leftUnnoticedForMs = -1;
      transport.onSendProgress!(() => (leftUnnoticedForMs = -1));
      const waiting = new Set<{ roomAt: Set<number> }>();
      const send = (bytes: number) => {
        const sent = transport.send(new Uint8Array(bytes));
        if (!sent) return;
        const waiter = { roomAt: new Set<number>() };
        waiting.add(waiter);
        void Promise.resolve(sent).then(() => waiting.delete(waiter));
      };

      let now = 0;
      const pass = async (ms: number) => {
        for (const end = now + ms; now < end; ) {
          now += 1;
          const before = socket.bufferedAmount;
          socket.drainOneMs();
          const left = before - socket.bufferedAmount;
          if (left > 0 && before > UNSEEN_BYTES && leftUnnoticedForMs < 0) leftUnnoticedForMs = 0;
          vi.advanceTimersByTime(1);
          for (let turn = 0; turn < 3; turn += 1) await Promise.resolve();
          if (leftUnnoticedForMs >= 0) leftUnnoticedForMs += 1;
          expect(leftUnnoticedForMs).toBeLessThan(NOTICED_WITHIN_MS);
          if (socket.bufferedAmount > ROOM_BYTES) continue;
          for (const waiter of waiting) {
            // Room may come and go between two looks. Once there was room at each of the ten
            // moments a look can fall on, one look has seen it.
            waiter.roomAt.add(now % LOOK_FOR_ROOM_MS);
            expect(waiter.roomAt.size).toBeLessThan(LOOK_FOR_ROOM_MS);
          }
        }
      };
      for (const { kib, everyMs, times } of sends) {
        for (let sent = 0; sent < times; sent += 1) {
          send(kib * KIB);
          await pass(everyMs);
        }
      }
      await pass(2 * NOTICED_WITHIN_MS);
      vi.clearAllTimers();
    }),
    { numRuns: 100 },
  );
}, 60_000);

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
