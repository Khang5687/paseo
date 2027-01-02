import type { ScheduleRun, StoredSchedule } from "@getpaseo/protocol/schedule/types";
import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  property,
  record,
} from "fast-check";
import { expect, it } from "vitest";
import { summarizeSchedule } from "./summary.js";

function schedule(runs: ScheduleRun[]): StoredSchedule {
  return {
    id: "s1",
    name: "Nightly check",
    prompt: "check",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "agent", agentId: "a1" },
    status: "active",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    runs,
  };
}

const run = record({
  minute: integer({ min: 0, max: 59 }),
  status: constantFrom("running" as const, "succeeded" as const, "failed" as const),
}).map(({ minute, status }) => {
  const at = `2026-12-24T09:${String(minute).padStart(2, "0")}:00.000Z`;
  return {
    id: `run-${minute}-${status}`,
    scheduledFor: at,
    startedAt: at,
    endedAt: status === "running" ? null : at,
    status,
    agentId: null,
    workspaceId: null,
    output: status === "succeeded" ? "a long output" : null,
    error: status === "failed" ? "Provider is out of credit" : null,
  } satisfies ScheduleRun;
});

it("rule: a schedule's list row carries how the newest run that ended went", () => {
  assertProperty(
    property(array(run, { maxLength: 6 }), (runs) => {
      const { lastRun } = summarizeSchedule(schedule(runs));
      const ends = runs.flatMap((entry) => (entry.endedAt === null ? [] : [entry.endedAt]));
      if (ends.length === 0) {
        expect(lastRun).toBeNull();
        return;
      }
      expect(lastRun?.endedAt).toBe(ends.toSorted().at(-1));
      expect(runs.some((entry) => entry.id === lastRun?.id)).toBe(true);
    }),
  );
});

it("keeps the runs and their output out of the list", () => {
  const summary = summarizeSchedule(
    schedule([
      {
        id: "r1",
        scheduledFor: "2026-12-24T09:00:00.000Z",
        startedAt: "2026-12-24T09:00:00.000Z",
        endedAt: "2026-12-24T09:01:00.000Z",
        status: "failed",
        agentId: "a2",
        workspaceId: "w2",
        output: "long",
        error: "no credit",
      },
    ]),
  );
  expect(summary).not.toHaveProperty("runs");
  expect(summary.lastRun).toEqual({
    id: "r1",
    endedAt: "2026-12-24T09:01:00.000Z",
    status: "failed",
    agentId: "a2",
    workspaceId: "w2",
    error: "no credit",
  });
});
