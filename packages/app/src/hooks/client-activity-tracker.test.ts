import { describe, expect, it, vi } from "vitest";
import {
  ACTIVITY_HEARTBEAT_THROTTLE_MS,
  createClientActivityTracker,
  type ClientActivityTracker,
  type ClientActivityTrackerInput,
  type HeartbeatClient,
  type HeartbeatPayload,
} from "./client-activity-tracker";

const START_MS = new Date("2026-04-19T10:00:00.000Z").getTime();

function createTestClock(initial = START_MS) {
  let t = initial;
  return {
    now: () => t,
    set(ms: number) {
      t = ms;
    },
    advance(ms: number) {
      t += ms;
    },
  };
}

interface FakeHeartbeatClient extends HeartbeatClient {
  isConnected: boolean;
  recordedHeartbeats: HeartbeatPayload[];
  latest(): HeartbeatPayload;
  reset(): void;
}

function createFakeHeartbeatClient(): FakeHeartbeatClient {
  const recorded: HeartbeatPayload[] = [];
  return {
    isConnected: true,
    recordedHeartbeats: recorded,
    sendHeartbeat(payload) {
      recorded.push(payload);
    },
    latest() {
      const last = recorded.at(-1);
      if (!last) throw new Error("Expected a heartbeat");
      return last;
    },
    reset() {
      recorded.length = 0;
    },
  };
}

function buildTracker(
  overrides: Partial<ClientActivityTrackerInput> & {
    client?: FakeHeartbeatClient;
    clock?: ReturnType<typeof createTestClock>;
  } = {},
): {
  tracker: ClientActivityTracker;
  client: FakeHeartbeatClient;
  clock: ReturnType<typeof createTestClock>;
} {
  const client = overrides.client ?? createFakeHeartbeatClient();
  const clock = overrides.clock ?? createTestClock();
  const tracker = createClientActivityTracker({
    client,
    deviceType: overrides.deviceType ?? "web",
    initialFocusedAgentId: overrides.initialFocusedAgentId ?? "agent-1",
    initialFocusedTerminalId: overrides.initialFocusedTerminalId ?? null,
    initialAppVisible: overrides.initialAppVisible ?? true,
    now: clock.now,
    onAppResumed: overrides.onAppResumed,
  });
  return { tracker, client, clock };
}

describe("client activity tracker", () => {
  it("includes the latest user-activity time in the next heartbeat", () => {
    const { tracker, client, clock } = buildTracker();

    clock.advance(5_250);
    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();

    expect(client.latest()).toMatchObject({
      deviceType: "web",
      focusedAgentId: "agent-1",
      appVisible: true,
      lastActivityAt: new Date(START_MS + 5_250).toISOString(),
    });
  });

  it("throttles repeated immediate heartbeats within the throttle window", () => {
    const { tracker, client, clock } = buildTracker();

    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();
    expect(client.recordedHeartbeats).toHaveLength(1);

    clock.advance(ACTIVITY_HEARTBEAT_THROTTLE_MS - 1);
    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();
    expect(client.recordedHeartbeats).toHaveLength(1);

    clock.advance(1);
    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();
    expect(client.recordedHeartbeats).toHaveLength(2);
  });

  it("reports the last activity of a burst without waiting for the next one", () => {
    vi.useFakeTimers({ now: START_MS });
    try {
      const { tracker, client } = buildTracker({
        clock: { ...createTestClock(), now: () => Date.now() },
      });
      for (let press = 0; press < 3; press += 1) {
        tracker.recordUserActivity();
        tracker.maybeSendImmediateHeartbeat();
        vi.advanceTimersByTime(1_000);
      }
      vi.advanceTimersByTime(10 * 60_000);

      expect(client.recordedHeartbeats.map((sent) => sent.lastActivityAt)).toEqual([
        new Date(START_MS).toISOString(),
        new Date(START_MS + 2_000).toISOString(),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports each spell of system activity once, though idle time comes in whole seconds", () => {
    const { tracker, client, clock } = buildTracker();
    tracker.sendHeartbeat();
    client.reset();

    clock.advance(15_000);
    tracker.notifySystemIdleMs(3_000);
    clock.advance(15_900);
    tracker.notifySystemIdleMs(18_000);
    clock.advance(15_000);
    tracker.notifySystemIdleMs(33_000);

    expect(client.recordedHeartbeats).toHaveLength(1);
    expect(client.latest().lastActivityAt).toBe(new Date(START_MS + 12_000).toISOString());
  });

  it("repeats itself only for a terminal someone can see", () => {
    const { tracker, client } = buildTracker({ initialFocusedTerminalId: "terminal-1" });
    tracker.sendTerminalViewHeartbeat();
    expect(client.recordedHeartbeats).toHaveLength(1);

    tracker.notifyAppVisibility(false);
    tracker.sendTerminalViewHeartbeat();
    tracker.notifyAppVisibility(true);
    tracker.setFocusedTerminalId(null);
    client.reset();
    tracker.sendTerminalViewHeartbeat();
    expect(client.recordedHeartbeats).toHaveLength(0);
  });

  it("sends one immediate heartbeat when the focused agent changes", () => {
    const { tracker, client, clock } = buildTracker();
    tracker.sendHeartbeat(); // simulate the on-connect heartbeat
    expect(client.recordedHeartbeats).toHaveLength(1);
    client.reset();

    clock.advance(5_000);
    tracker.setFocusedAgentId("agent-2");

    expect(client.recordedHeartbeats).toHaveLength(1);
    expect(client.latest()).toMatchObject({
      focusedAgentId: "agent-2",
      lastActivityAt: new Date(START_MS + 5_000).toISOString(),
    });
  });

  it("ignores focused-agent updates that do not change the value", () => {
    const { tracker, client } = buildTracker({ initialFocusedAgentId: "agent-1" });

    tracker.setFocusedAgentId("agent-1");

    expect(client.recordedHeartbeats).toHaveLength(0);
  });

  it("sends one immediate heartbeat when the focused terminal changes", () => {
    const { tracker, client, clock } = buildTracker({ initialFocusedTerminalId: null });

    clock.advance(5_000);
    tracker.setFocusedTerminalId("terminal-1");

    expect(client.recordedHeartbeats).toHaveLength(1);
    expect(client.latest()).toMatchObject({
      focusedAgentId: "agent-1",
      focusedTerminalId: "terminal-1",
      lastActivityAt: new Date(START_MS + 5_000).toISOString(),
    });
  });

  it("drives lastActivityAt forward from system idle polling", () => {
    const { tracker, client, clock } = buildTracker();

    clock.advance(5_000);
    tracker.notifySystemIdleMs(0);
    clock.advance(5_000);
    tracker.notifySystemIdleMs(0);
    clock.advance(5_000);
    tracker.notifySystemIdleMs(0);
    tracker.sendHeartbeat();

    expect(client.latest().lastActivityAt).toBe(new Date(START_MS + 15_000).toISOString());
  });

  it("sets lastActivityAt to now minus the system idle time", () => {
    const { tracker, client, clock } = buildTracker();

    clock.advance(15_000);
    tracker.notifySystemIdleMs(2_000);
    tracker.sendHeartbeat();

    expect(client.latest().lastActivityAt).toBe(new Date(START_MS + 13_000).toISOString());
  });

  it("tells the host once when the screen goes off, and again when it is back", () => {
    const { tracker, client } = buildTracker();
    tracker.notifyScreenOff(false);
    expect(client.recordedHeartbeats).toHaveLength(0);

    tracker.notifyScreenOff(true);
    tracker.notifyScreenOff(true);
    tracker.sendHeartbeat(); // after a reconnect
    tracker.notifyScreenOff(false);
    expect(client.recordedHeartbeats.map((sent) => sent.screenOff)).toEqual([
      true,
      true,
      undefined,
    ]);
  });

  it("ignores failed system idle polls", () => {
    const { tracker, client, clock } = buildTracker();
    tracker.sendHeartbeat();
    const before = client.latest().lastActivityAt;

    clock.advance(15_000);
    tracker.notifySystemIdleMs(null);
    tracker.sendHeartbeat();

    expect(client.latest().lastActivityAt).toBe(before);
  });

  it("never moves lastActivityAt backward from a system idle poll", () => {
    const { tracker, client, clock } = buildTracker();

    clock.advance(5_000);
    tracker.recordUserActivity();
    const userActivityAt = new Date(clock.now()).toISOString();

    clock.advance(10_000);
    tracker.notifySystemIdleMs(20_000); // would imply activity 5_000 ms before start
    tracker.sendHeartbeat();

    expect(client.latest().lastActivityAt).toBe(userActivityAt);
  });

  it("emits an appVisibilityChangedAt and runs onAppResumed when becoming visible after backgrounding", () => {
    let resumed: number | null = null;
    const { tracker, client, clock } = buildTracker({
      initialAppVisible: true,
      onAppResumed: (awayMs) => {
        resumed = awayMs;
      },
    });

    clock.advance(2_000);
    const hideTransition = tracker.notifyAppVisibility(false);
    expect(hideTransition.changed).toBe(true);

    clock.advance(8_000);
    const showTransition = tracker.notifyAppVisibility(true);
    expect(showTransition.changed).toBe(true);
    expect(resumed).toBe(8_000);

    tracker.sendHeartbeat();
    expect(client.latest()).toMatchObject({
      appVisible: true,
      appVisibilityChangedAt: new Date(START_MS + 10_000).toISOString(),
      lastActivityAt: new Date(START_MS + 10_000).toISOString(),
    });
  });

  it("treats no-op visibility transitions as no change", () => {
    const { tracker } = buildTracker({ initialAppVisible: true });
    const result = tracker.notifyAppVisibility(true);
    expect(result.changed).toBe(false);
  });

  it("does not call onAppResumed when transitioning visible→visible or from initial-visible to hidden", () => {
    let resumed: number | null = null;
    const { tracker } = buildTracker({
      initialAppVisible: true,
      onAppResumed: (awayMs) => {
        resumed = awayMs;
      },
    });

    tracker.notifyAppVisibility(false);
    expect(resumed).toBeNull();
  });

  it("skips heartbeats while the client is disconnected", () => {
    const client = createFakeHeartbeatClient();
    client.isConnected = false;
    const { tracker, clock } = buildTracker({ client });

    tracker.sendHeartbeat();
    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();
    clock.advance(10_000);
    tracker.setFocusedAgentId("agent-2");

    expect(client.recordedHeartbeats).toHaveLength(0);
  });
});
