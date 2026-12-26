import { array, assert as assertProperty, constantFrom, date, property } from "fast-check";
import { expect, test } from "vitest";
import {
  backgroundWorkCount,
  backgroundWorkText,
  formatWaitingLabel,
  listedBackgroundWork,
  tallyBackgroundWork,
} from "./presentation";

test("rule: a pull request the chat only watches is listed, and never counts as running", () => {
  const day = date({
    min: new Date("2026-01-01"),
    max: new Date("2027-01-01"),
    noInvalidDate: true,
  });
  assertProperty(
    property(
      array(constantFrom("shell", "watch"), { maxLength: 6 }),
      array(day, { maxLength: 3 }),
      (work, heartbeats) => {
        const shells = work.filter((kind) => kind === "shell").length;
        const watches = work.length - shells;
        const runs = heartbeats.map((at) => at.toISOString()).toSorted();

        const items = [
          ...work.map((kind) => ({ kind, ...(kind === "watch" ? { idle: true } : {}) })),
          ...runs.map((nextRunAt) => ({ kind: "heartbeat", nextRunAt, idle: true })),
        ];
        const listed = listedBackgroundWork(items);
        const expected = { running: shells, scheduled: 0, idle: watches, nextRunAt: null };
        const summary = {
          count: items.length,
          ...(shells === items.length ? {} : { runningCount: shells }),
          ...(runs.length > 0 ? { heartbeatCount: runs.length, nextRunAt: runs[0] } : {}),
        };
        expect(tallyBackgroundWork(listed, summary)).toEqual(expected);
        expect(listed).toHaveLength(work.length);
        // The same before the list has come.
        expect(tallyBackgroundWork(null, summary)).toEqual(expected);
      },
    ),
  );
});

test("shows descriptions and commands once, with useful fallbacks", () => {
  expect(
    backgroundWorkText({ description: "Watch build", command: "tail -f build.log" }, "Monitor"),
  ).toEqual({ title: "Watch build", command: "tail -f build.log" });
  expect(backgroundWorkText({ description: null, command: "sleep 10" }, "Shell")).toEqual({
    title: "sleep 10",
    command: null,
  });
  expect(backgroundWorkText({ description: "sleep 10", command: "sleep 10" }, "Shell")).toEqual({
    title: "sleep 10",
    command: null,
  });
  expect(backgroundWorkText({ description: null }, "Shell")).toEqual({
    title: "Shell",
    command: null,
  });
});

test("a waiting label names the job, cuts long commands, and never reads as a bare word", () => {
  expect(formatWaitingLabel("fork build")).toBe("Waiting: fork build");
  expect(formatWaitingLabel("")).toBe("Waiting: background job");
  expect(formatWaitingLabel("for i in $(seq 1 1200); do echo", 12)).toBe("Waiting: for i in $(…");
  expect(formatWaitingLabel("npm test", 12)).toBe("Waiting: npm test");
});

test("a heartbeat waits for its time instead of counting as running work", () => {
  const shell = {};
  const weekly = { nextRunAt: "2026-06-06T09:00:00.000Z" };
  const hourly = { nextRunAt: "2026-06-01T11:00:00.000Z" };
  expect(tallyBackgroundWork([weekly], { count: 1, runningCount: 0 })).toEqual({
    running: 0,
    scheduled: 1,
    idle: 0,
    nextRunAt: weekly.nextRunAt,
  });
  expect(tallyBackgroundWork([shell, weekly, hourly], { count: 3, runningCount: 1 })).toEqual({
    running: 1,
    scheduled: 2,
    idle: 0,
    nextRunAt: hourly.nextRunAt,
  });
});

test("before the list loads, the agent summary decides what spins", () => {
  expect(
    tallyBackgroundWork(null, { count: 1, runningCount: 0, nextRunAt: "2026-06-06T09:00:00.000Z" }),
  ).toEqual({ running: 0, scheduled: 1, idle: 0, nextRunAt: "2026-06-06T09:00:00.000Z" });
  expect(tallyBackgroundWork(null, { count: 2 })).toEqual({
    running: 2,
    scheduled: 0,
    idle: 0,
    nextRunAt: null,
  });
  expect(tallyBackgroundWork(null, { count: 2, runningCount: 0 })).toEqual({
    running: 0,
    scheduled: 0,
    idle: 2,
    nextRunAt: null,
  });
});

test("a watch is listed but never counts as running", () => {
  const watch = { idle: true };
  expect(tallyBackgroundWork([watch, watch], { count: 2, runningCount: 0 })).toEqual({
    running: 0,
    scheduled: 0,
    idle: 2,
    nextRunAt: null,
  });
  expect(tallyBackgroundWork([{}, watch], { count: 2, runningCount: 1 }).running).toBe(1);
});

test("before the list loads, heartbeats the summary names stay out of the tally", () => {
  expect(
    tallyBackgroundWork(null, {
      count: 3,
      runningCount: 1,
      heartbeatCount: 1,
      nextRunAt: "2026-06-06T09:00:00.000Z",
    }),
  ).toEqual({ running: 1, scheduled: 0, idle: 1, nextRunAt: null });
});

const heartbeat = { kind: "heartbeat" };
const watch = { kind: "monitor" };

test("keeps a PR watch listed and leaves heartbeats to their own pill", () => {
  expect(listedBackgroundWork([heartbeat, watch])).toEqual([watch]);
});

test("counts the list once it has arrived, whatever the agent's summary says", () => {
  // A daemon that does not count PR watches as running.
  const summary = { count: 1, runningCount: 0 };
  expect(backgroundWorkCount({ listed: [watch], status: "ready", summary })).toBe(1);
  expect(backgroundWorkCount({ listed: [], status: "ready", summary })).toBe(0);
});

test("before the list arrives, counts only work that cannot be a heartbeat", () => {
  const waiting = { count: 2, runningCount: 0 };
  expect(backgroundWorkCount({ listed: null, status: "loading", summary: waiting })).toBe(0);
  expect(backgroundWorkCount({ listed: null, status: "loading", summary: { count: 2 } })).toBe(2);
});

test("keeps the pill, and so Retry, when the list fails to load", () => {
  const summary = { count: 1, runningCount: 0 };
  expect(backgroundWorkCount({ listed: null, status: "error", summary })).toBe(1);
});
