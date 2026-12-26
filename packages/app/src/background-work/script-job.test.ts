import { expect, test } from "vitest";
import { formatTodoSteps, scriptJobProgress } from "./script-job";

const MINUTE = 60_000;
const startedAt = "2026-12-01T10:00:00.000Z";
const start = Date.parse(startedAt);

test("a job 90 seconds in says one minute, as its timer does", () => {
  const item = { startedAt, job: { logPath: "/x.log", status: "running" } } as const;
  expect(scriptJobProgress(item, start + 1.5 * MINUTE).label).toBe("running 1 min");
  expect(scriptJobProgress(item, start + 0.5 * MINUTE).label).toBe("running <1 min");
});

test("a job with an estimate fills its bar and counts down the minutes left", () => {
  const item = {
    startedAt,
    job: { logPath: "/x.log", status: "running", estimateMs: 84 * MINUTE },
  };
  expect(scriptJobProgress(item, start + 42 * MINUTE)).toEqual({
    state: "running",
    fraction: 0.5,
    slow: false,
    label: "about 42 min left",
  });
  // Half a minute left still says one minute, never zero.
  expect(scriptJobProgress(item, start + 83.5 * MINUTE).label).toBe("about 1 min left");
});

test("past the estimate the bar is striped and the label says longer than usual", () => {
  const item = {
    startedAt,
    job: { logPath: "/x.log", status: "running", estimateMs: 84 * MINUTE },
  };
  expect(scriptJobProgress(item, start + 92 * MINUTE)).toEqual({
    state: "running",
    fraction: 1,
    slow: true,
    label: "longer than usual · 92 min",
  });
});

test("a first run has no bar and only counts up", () => {
  const item = { startedAt, job: { logPath: "/x.log", status: "running" } };
  expect(scriptJobProgress(item, start + 12 * MINUTE)).toEqual({
    state: "running",
    fraction: null,
    slow: false,
    label: "running 12 min",
  });
});

test("an ended job says how it went and how long it took", () => {
  const endedAt = new Date(start + 84 * MINUTE).toISOString();
  const later = start + 120 * MINUTE;
  expect(
    scriptJobProgress({ startedAt, job: { logPath: "/x.log", status: "ok", endedAt } }, later),
  ).toMatchObject({ state: "ok", label: "done · 84 min" });
  expect(
    scriptJobProgress({ startedAt, job: { logPath: "/x.log", status: "failed", endedAt } }, later),
  ).toMatchObject({ state: "failed", label: "failed · 84 min" });
});

test("agent steps read as done of total", () => {
  expect(formatTodoSteps({ completed: 3, total: 7 })).toBe("3 of 7 steps");
});
