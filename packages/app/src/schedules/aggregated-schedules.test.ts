import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { describe, expect, it } from "vitest";
import {
  ALL_SCHEDULE_HOSTS_FAILED_MESSAGE,
  fetchAggregatedSchedules,
  type ScheduleRuntime,
  type ScheduleRuntimeSnapshot,
} from "./aggregated-schedules";

function makeSchedule(overrides: Partial<ScheduleSummary> = {}): ScheduleSummary {
  return {
    id: "schedule-1",
    name: "Nightly",
    prompt: "Run the task",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "new-agent", config: { provider: "codex", cwd: "/tmp/project" } },
    status: "active",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    nextRunAt: "2026-07-02T01:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    ...overrides,
  };
}

function makeRuntime(input: {
  snapshots: Record<string, ScheduleRuntimeSnapshot | null>;
  schedules?: Record<string, ScheduleSummary[]>;
  errors?: Record<string, string>;
  beforeResponse?: () => Promise<void>;
}): ScheduleRuntime {
  return {
    getSnapshot: (serverId) => input.snapshots[serverId] ?? null,
    getClient: (serverId) => {
      const schedules = input.schedules?.[serverId];
      if (!schedules) {
        return null;
      }
      return {
        scheduleList: async () => {
          await input.beforeResponse?.();
          return { requestId: "test-request", schedules, error: input.errors?.[serverId] ?? null };
        },
      };
    },
  };
}

const HOST = {
  online: { connectionStatus: "online", hasEverSettledConnection: true },
  /** On its first try since the app opened. */
  connecting: { connectionStatus: "connecting", hasEverSettledConnection: false },
  "trying again": { connectionStatus: "connecting", hasEverSettledConnection: true },
} as const satisfies Record<string, ScheduleRuntimeSnapshot>;

function makeTransitionRuntime(
  initial: keyof typeof HOST,
  next: keyof typeof HOST,
  schedule: ScheduleSummary,
) {
  const snapshots: Record<string, ScheduleRuntimeSnapshot> = {
    "host-a": HOST.online,
    "host-b": HOST[initial],
  };
  return makeRuntime({
    snapshots,
    schedules: { "host-a": [], "host-b": [schedule] },
    beforeResponse: async () => {
      // Both hosts have been considered before the first response arrives.
      await Promise.resolve();
      snapshots["host-b"] = HOST[next];
    },
  });
}

describe("fetchAggregatedSchedules load state", () => {
  it("does not report loaded empty while known hosts are still connecting", async () => {
    const result = await fetchAggregatedSchedules({
      lastAnswers: new Map(),
      hosts: [
        { serverId: "host-a", serverName: "Host A" },
        { serverId: "host-b", serverName: "Host B" },
      ],
      runtime: makeRuntime({
        snapshots: {
          "host-a": HOST.connecting,
          "host-b": HOST.connecting,
        },
      }),
    });

    expect(result.status).not.toBe("loaded");
    expect(result).toEqual({ status: "unanswered" });
  });

  it("reports loaded empty after all reachable hosts answer with no schedules", async () => {
    const result = await fetchAggregatedSchedules({
      lastAnswers: new Map(),
      hosts: [
        { serverId: "host-a", serverName: "Host A" },
        { serverId: "host-b", serverName: "Host B" },
      ],
      runtime: makeRuntime({
        snapshots: {
          "host-a": HOST.online,
          "host-b": HOST.online,
        },
        schedules: {
          "host-a": [],
          "host-b": [],
        },
      }),
    });

    expect(result).toEqual({ status: "loaded", data: [], hostWarnings: [] });
  });

  it("shows the empty result with a warning while another host is connecting", async () => {
    const result = await fetchAggregatedSchedules({
      lastAnswers: new Map(),
      hosts: [
        { serverId: "host-a", serverName: "Host A" },
        { serverId: "host-b", serverName: "Host B" },
      ],
      runtime: makeRuntime({
        snapshots: {
          "host-a": HOST.online,
          "host-b": HOST.connecting,
        },
        schedules: {
          "host-a": [],
        },
      }),
    });

    expect(result).toEqual({
      status: "loaded",
      data: [],
      hostWarnings: [
        {
          serverId: "host-b",
          serverName: "Host B",
          reason: "connecting",
        },
      ],
    });
  });

  it("keeps the schedules of a host that dropped, under its name of now", async () => {
    const schedule = makeSchedule();
    const lastAnswers = new Map();
    const snapshots: Record<string, ScheduleRuntimeSnapshot> = { "host-a": HOST.online };
    const runtime = makeRuntime({ snapshots, schedules: { "host-a": [schedule] } });
    const read = (serverName: string) =>
      fetchAggregatedSchedules({
        hosts: [{ serverId: "host-a", serverName }],
        runtime,
        lastAnswers,
      });
    await read("Host A");
    snapshots["host-a"] = HOST["trying again"];
    expect(await read("Renamed")).toEqual({
      status: "loaded",
      data: [{ ...schedule, serverId: "host-a", serverName: "Renamed" }],
      hostWarnings: [],
    });
  });

  it.each([
    { initial: "connecting", next: "online", includedHosts: [], missingHosts: ["host-b"] },
    { initial: "online", next: "connecting", includedHosts: ["host-b"], missingHosts: [] },
  ] as const)(
    "keeps warnings consistent when a host changes from $initial to $next",
    async ({ initial, next, includedHosts, missingHosts }) => {
      const schedule = makeSchedule();
      const result = await fetchAggregatedSchedules({
        lastAnswers: new Map(),
        hosts: [
          { serverId: "host-a", serverName: "Host A" },
          { serverId: "host-b", serverName: "Host B" },
        ],
        runtime: makeTransitionRuntime(initial, next, schedule),
      });
      expect(result).toEqual({
        status: "loaded",
        data: includedHosts.map((serverId) => ({ ...schedule, serverId, serverName: "Host B" })),
        hostWarnings: missingHosts.map((serverId) => ({
          serverId,
          serverName: "Host B",
          reason: "connecting",
        })),
      });
    },
  );

  it("keeps the error state when the only connected host fails", async () => {
    await expect(
      fetchAggregatedSchedules({
        lastAnswers: new Map(),
        hosts: [
          { serverId: "host-a", serverName: "Host A" },
          { serverId: "host-b", serverName: "Host B" },
        ],
        runtime: makeRuntime({
          snapshots: {
            "host-a": HOST.online,
            "host-b": HOST.connecting,
          },
          schedules: { "host-a": [] },
          errors: { "host-a": "Schedule storage unavailable" },
        }),
      }),
    ).rejects.toThrow(ALL_SCHEDULE_HOSTS_FAILED_MESSAGE);
  });

  it("loads reachable host data when another known host is still connecting", async () => {
    const schedule = makeSchedule();
    const result = await fetchAggregatedSchedules({
      lastAnswers: new Map(),
      hosts: [
        { serverId: "host-a", serverName: "Host A" },
        { serverId: "host-b", serverName: "Host B" },
      ],
      runtime: makeRuntime({
        snapshots: {
          "host-a": HOST.online,
          "host-b": HOST.connecting,
        },
        schedules: {
          "host-a": [schedule],
        },
      }),
    });

    expect(result).toEqual({
      status: "loaded",
      data: [{ ...schedule, serverId: "host-a", serverName: "Host A" }],
      hostWarnings: [
        {
          serverId: "host-b",
          serverName: "Host B",
          reason: "connecting",
        },
      ],
    });
  });
});
