import {
  assert as assertProperty,
  constant,
  constantFrom,
  oneof,
  option,
  property,
  record,
  string,
} from "fast-check";
import { expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { ScheduleDerivedState } from "./schedule-derivation";
import { describeScheduleStatus } from "./schedule-status";

const states = constantFrom<ScheduleDerivedState>(
  "active",
  "paused",
  "expired",
  "finished",
  "targetGone",
);
const lastRun = record({
  id: constant("run-1"),
  endedAt: constant("2026-12-24T09:00:00.000Z"),
  status: constantFrom("succeeded" as const, "failed" as const),
  agentId: option(constant("agent-1")),
  workspaceId: constant(null),
  error: option(oneof(string(), constantFrom("", "\n \n", "\nProvider is out of credit\nstack"))),
});

it("rule: a schedule whose last run failed says so in red, with the reason, and never looks fine", () => {
  assertProperty(
    property(states, option(lastRun), (state, run) => {
      const view = describeScheduleStatus({ schedule: { lastRun: run }, state, t: i18n.t });
      const failed = run?.status === "failed";
      expect(view.failure !== null).toBe(failed);
      if (!failed) return;
      expect(view.badge.variant).not.toBe("success");
      const reason = (run.error ?? "").split("\n").find((line) => line.trim() !== "");
      if (reason) expect(view.failure).toContain(reason.trim());
    }),
  );
});

it("puts Failed on the badge, keeps the reason to one line, and names the chat of that run", () => {
  const schedule = {
    lastRun: {
      id: "run-1",
      endedAt: "2026-12-24T09:00:00.000Z",
      status: "failed" as const,
      agentId: "agent-1",
      workspaceId: null,
      error: "Provider is out of credit\n  at run (runner.ts:12)",
    },
  };
  expect(describeScheduleStatus({ schedule, state: "active", t: i18n.t })).toEqual({
    badge: { label: "Failed", variant: "error" },
    failure: "Last run failed: Provider is out of credit",
    lastRunAgentId: "agent-1",
  });
  const badge = (state: "finished" | "paused") =>
    describeScheduleStatus({ schedule, state, t: i18n.t }).badge.label;
  expect(badge("finished")).toBe("Failed");
  expect(badge("paused")).toBe("Paused");
});

it("says nothing about the last run for a host that does not send it", () => {
  expect(describeScheduleStatus({ schedule: {}, state: "active", t: i18n.t })).toEqual({
    badge: { label: "Active", variant: "success" },
    failure: null,
    lastRunAgentId: null,
  });
});
