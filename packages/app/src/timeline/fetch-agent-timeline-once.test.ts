import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  DaemonClient,
  type DaemonTransport,
  type FetchAgentTimelineOptions,
} from "@getpaseo/client/internal/daemon-client";
import { fetchAgentTimelineOnce } from "./fetch-agent-timeline-once";
import { planTimelineCatchUpAfter, planTimelineTailFetch } from "./timeline-sync-plan";

/** How long the slow link takes to bring one history page back. Pages arrive one by one. */
const PAGE_MS = 90_000;

interface HistoryRequest {
  requestId: string;
  agentId: string;
  direction: string;
  cursor?: { seq: number };
}

/** A host behind a link that is alive (it answers pings) and slow (each page takes PAGE_MS). */
class SlowHost {
  readonly requests: HistoryRequest[] = [];
  private onMessage: (data: unknown, isBinary: boolean) => void = () => {};
  private onOpen: () => void = () => {};
  private onClose: (event?: unknown) => void = () => {};
  private linkFreeAt = 0;

  readonly client = new DaemonClient({
    url: "ws://slow-host",
    clientId: "slow-link-test",
    reconnect: { enabled: false },
    transportFactory: (): DaemonTransport => ({
      send: (data) => this.receive(String(data)),
      close: () => {},
      onMessage: (handler) => {
        this.onMessage = handler;
        return () => {};
      },
      onOpen: (handler) => {
        this.onOpen = handler;
        return () => {};
      },
      onClose: (handler) => {
        this.onClose = handler;
        return () => {};
      },
      onError: () => () => {},
    }),
  });

  async connect(): Promise<void> {
    const connected = this.client.connect();
    this.onOpen();
    this.reply({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "srv-slow",
        hostname: null,
        version: null,
        features: { ownedSubscriptions: true },
      },
    });
    await connected;
  }

  dropConnection(): void {
    this.linkFreeAt = 0;
    this.onClose({ code: 1006 });
  }

  ask(options: FetchAgentTimelineOptions) {
    return fetchAgentTimelineOnce(this.client, "agent-a", options);
  }

  private reply(message: unknown): void {
    this.onMessage(JSON.stringify({ type: "session", message }), false);
  }

  private receive(data: string): void {
    const frame = JSON.parse(data);
    if (frame.type === "ping") {
      this.onMessage(JSON.stringify({ type: "pong" }), false);
      return;
    }
    if (frame.message?.type !== "fetch_agent_timeline_request") return;
    const request: HistoryRequest = frame.message;
    this.requests.push(request);
    this.linkFreeAt = Math.max(Date.now(), this.linkFreeAt) + PAGE_MS;
    setTimeout(() => {
      this.reply({
        type: "fetch_agent_timeline_response",
        payload: {
          requestId: request.requestId,
          agentId: request.agentId,
          agent: null,
          direction: request.direction,
          projection: "projected",
          epoch: "epoch-1",
          reset: false,
          staleCursor: false,
          gap: false,
          window: { minSeq: 1, maxSeq: 9, nextSeq: 10 },
          startCursor: null,
          endCursor: null,
          hasOlder: false,
          hasNewer: false,
          entries: [],
          error: null,
        },
      });
    }, this.linkFreeAt - Date.now());
  }
}

let host: SlowHost;

beforeEach(async () => {
  vi.useFakeTimers();
  host = new SlowHost();
  await host.connect();
});

afterEach(async () => {
  await host.client.close();
  vi.useRealTimers();
});

test("a page slower than a minute is waited for, and asking again joins it", async () => {
  const first = host.ask(planTimelineTailFetch());
  await vi.advanceTimersByTimeAsync(75_000);
  const again = host.ask(planTimelineTailFetch());
  await vi.advanceTimersByTimeAsync(PAGE_MS - 75_000);

  await expect(Promise.all([first, again])).resolves.toHaveLength(2);
  expect(host.requests).toHaveLength(1);
});

test("another ask in the same direction waits until the open one is answered", async () => {
  const first = host.ask(planTimelineCatchUpAfter({ epoch: "epoch-1", seq: 4 }));
  const second = host.ask(planTimelineCatchUpAfter({ epoch: "epoch-1", seq: 7 }));
  await vi.advanceTimersByTimeAsync(PAGE_MS - 1);
  expect(host.requests.map((request) => request.cursor?.seq)).toEqual([4]);

  await vi.advanceTimersByTimeAsync(1);
  await first;
  expect(host.requests.map((request) => request.cursor?.seq)).toEqual([4, 7]);
  await vi.advanceTimersByTimeAsync(PAGE_MS);
  await second;
});

test("a lost connection drops the waiting asks, so the next one starts with nothing open", async () => {
  const outcomes = Promise.allSettled([
    host.ask(planTimelineCatchUpAfter({ epoch: "epoch-1", seq: 4 })),
    host.ask(planTimelineCatchUpAfter({ epoch: "epoch-1", seq: 7 })),
  ]);
  host.dropConnection();
  expect((await outcomes).map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);

  await host.connect();
  const fresh = host.ask(planTimelineCatchUpAfter({ epoch: "epoch-1", seq: 9 }));
  await vi.advanceTimersByTimeAsync(PAGE_MS);
  await fresh;
  expect(host.requests.map((request) => request.cursor?.seq)).toEqual([4, 9]);
});
