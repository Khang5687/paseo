import { getEventListeners } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import pino from "pino";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import { JsonlRpcProcess } from "../jsonl-rpc-process.js";
import { establishOmpProtocol, type OmpProtocolTransport } from "./protocol-session.js";

function transportHarness() {
  let receiveMessage: ((message: Record<string, unknown>) => void) | null = null;
  const closeController = new AbortController();
  const requests: Array<{ command: Record<string, unknown>; timeoutMs: number | null }> = [];
  let response: unknown = { protocolVersion: 2 };
  // OMP answers a command it does not know with an error response.
  const unknownCommands = new Set<string>();
  const transport: OmpProtocolTransport = {
    onMessage(receiver) {
      receiveMessage = receiver;
      return () => {
        receiveMessage = null;
      };
    },
    closed: closeController.signal,
    async request(command, timeoutMs) {
      requests.push({ command, timeoutMs });
      if (unknownCommands.has(String(command.type))) {
        throw new Error(`Unknown command: ${String(command.type)}`);
      }
      return response;
    },
  };
  return {
    transport,
    requests,
    emitReady: (frame: Record<string, unknown>) => receiveMessage?.(frame),
    setResponse: (value: unknown) => {
      response = value;
    },
    rejectCommand: (type: string) => {
      unknownCommands.add(type);
    },
    closeSubscribed: () => getEventListeners(transport.closed, "abort").length > 0,
  };
}

/** The events OMP repeats a tool's result in, and what it does with output nobody has read yet. */
const RESULT_EVENTS = [
  "tool_execution_end",
  "message_start",
  "message_end",
  "turn_end",
  "agent_end",
];
const OMP_UNREAD_LIMIT = 128 * 1024 * 1024;
const LARGEST_RESULT_SEEN = 22_400_000;

const V2_READY = {
  type: "ready",
  supportedProtocolVersions: [1, 2],
  maxFrameBytes: 1024 * 1024,
  maxReassembledFrameBytes: 64 * 1024 * 1024,
};

afterEach(() => {
  vi.useRealTimers();
});

test("rule: a tool result as big as the ones I had never fills OMP's output, and still shows in the chat", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 0, max: LARGEST_RESULT_SEEN }),
      constantFrom(V2_READY, { ...V2_READY, supportedProtocolVersions: [1, 2, 3] }),
      async (resultBytes, ready) => {
        const harness = transportHarness();
        const starting = establishOmpProtocol(harness.transport, pino({ level: "silent" }));
        harness.emitReady(ready);
        await starting;

        const filter = harness.requests.find(({ command }) => command.type === "set_event_filter");
        // Without a filter OMP sends every event.
        const asked = new Set((filter?.command.events as string[] | undefined) ?? RESULT_EVENTS);
        const copies = RESULT_EVENTS.filter((event) => asked.has(event)).length;
        // A big frame goes out as base64, a third larger.
        expect(copies * resultBytes * (4 / 3)).toBeLessThan(OMP_UNREAD_LIMIT);
        expect([...asked]).toContain("tool_execution_end");
      },
    ),
  );
});

describe("establishOmpProtocol", () => {
  it("reports an unavailable working directory during startup", async () => {
    const root = await mkdtemp(join(tmpdir(), "omp-startup-"));
    const logger = pino({ level: "silent" });
    const transport = new JsonlRpcProcess({
      launch: { command: process.execPath, args: ["--version"], cwd: join(root, "missing") },
      logger,
    });
    try {
      await expect(
        establishOmpProtocol(transport, logger, { readyTimeoutMs: 300 }),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await transport.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports why startup was canceled when the transport closes", async () => {
    const logger = pino({ level: "silent" });
    const transport = new JsonlRpcProcess({
      launch: {
        command: process.execPath,
        args: ["-e", "process.stdin.resume()"],
        cwd: process.cwd(),
      },
      logger,
    });
    const reason = new Error("Provider refresh canceled");
    const result = expect(establishOmpProtocol(transport, logger)).rejects.toBe(reason);
    await transport.close(reason);
    await result;
  });

  it("owns readiness and v2 negotiation", async () => {
    const harness = transportHarness();
    const negotiation = establishOmpProtocol(harness.transport, pino({ level: "silent" }));
    harness.emitReady(V2_READY);
    await negotiation;
    expect(harness.requests.map((request) => request.command.type)).toEqual([
      "negotiate_protocol",
      "set_event_filter",
    ]);
    expect(harness.requests[0]).toEqual({
      command: { type: "negotiate_protocol", protocolVersion: 2 },
      timeoutMs: 30_000,
    });
    expect(harness.closeSubscribed()).toBe(false);
  });

  it("asks OMP only for the events Paseo reads, without turn_end", async () => {
    const harness = transportHarness();
    const negotiation = establishOmpProtocol(harness.transport, pino({ level: "silent" }));
    harness.emitReady(V2_READY);
    await negotiation;
    const events = harness.requests.find((request) => request.command.type === "set_event_filter")
      ?.command.events;
    expect(events).toEqual(
      expect.arrayContaining(["message_update", "message_end", "tool_execution_end", "agent_end"]),
    );
    // turn_end repeats every tool result of the turn, and Paseo never reads it.
    expect(events).not.toContain("turn_end");
  });

  it("starts when OMP has no event filter", async () => {
    const harness = transportHarness();
    harness.rejectCommand("set_event_filter");
    const negotiation = establishOmpProtocol(harness.transport, pino({ level: "silent" }));
    harness.emitReady(V2_READY);
    await expect(negotiation).resolves.toBeUndefined();
  });

  it("uses the configured RPC timeout while waiting for a cold OMP", async () => {
    vi.useFakeTimers();
    const harness = transportHarness();
    const negotiation = establishOmpProtocol(harness.transport, pino({ level: "silent" }), {
      readyTimeoutMs: 60_000,
      requestTimeoutMs: 60_000,
    });
    const outcome = negotiation.then(
      () => "resolved",
      () => "rejected",
    );

    await vi.advanceTimersByTimeAsync(12_000);
    harness.emitReady(V2_READY);

    await expect(outcome).resolves.toBe("resolved");
  });

  it("waits 20 seconds for OMP to become ready", async () => {
    vi.useFakeTimers();
    const harness = transportHarness();
    const negotiation = establishOmpProtocol(harness.transport, pino({ level: "silent" }));
    const outcome = negotiation.then(
      () => "resolved",
      (error: unknown) =>
        error instanceof Error ? error.message : "rejected with a non-Error value",
    );

    await vi.advanceTimersByTimeAsync(19_999);
    expect(harness.closeSubscribed()).toBe(true);
    expect(await Promise.race([outcome, Promise.resolve("pending")])).toBe("pending");

    await vi.advanceTimersByTimeAsync(1);
    await expect(outcome).resolves.toBe(
      "OMP did not start within 20 seconds, so nothing was sent to it",
    );
    expect(harness.closeSubscribed()).toBe(false);
  });

  it("keeps protocol v1 when the ready frame has no matching capability", async () => {
    const harness = transportHarness();
    const negotiation = establishOmpProtocol(harness.transport, pino({ level: "silent" }));
    harness.emitReady({ type: "ready" });
    await negotiation;
    expect(harness.requests.map((request) => request.command.type)).toEqual(["set_event_filter"]);
  });

  it("rejects a peer that does not confirm v2", async () => {
    const harness = transportHarness();
    harness.setResponse({ protocolVersion: 1 });
    const negotiation = establishOmpProtocol(harness.transport, pino({ level: "silent" }));
    harness.emitReady(V2_READY);
    await expect(negotiation).rejects.toThrow("OMP did not accept RPC protocol v2");
  });
});
