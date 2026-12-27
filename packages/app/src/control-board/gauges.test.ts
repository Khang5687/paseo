import { describe, expect, it } from "vitest";
import { DEFAULT_USAGE_PREFERENCES, type UsagePreferences } from "@/usage/preferences";
import type { UsageReportEntry, UsageWindow } from "@/usage/types";
import { gaugeTone, pickBoardGauges } from "./gauges";

function report(input: {
  sourceId: string;
  sourceLabel: string;
  account?: string;
  fetchedAt?: string;
  windows: UsageWindow[];
}): UsageReportEntry {
  return {
    id: `${input.sourceId}:${input.account ?? "default"}`,
    account: input.account ? { label: input.account } : {},
    fetchedAt: input.fetchedAt ?? "2026-01-01T00:00:00.000Z",
    sourceId: input.sourceId,
    sourceLabel: input.sourceLabel,
    report: { status: "available", windows: input.windows },
  };
}

function claude(fiveHour: number, week: number, fetchedAt?: string): UsageReportEntry {
  return report({
    sourceId: "claude",
    sourceLabel: "Claude",
    fetchedAt,
    windows: [
      { id: "five-hour", label: "Session", shortLabel: "5h", usedPct: fiveHour, summary: true },
      { id: "weekly", label: "Weekly", shortLabel: "wk", usedPct: week, summary: true },
    ],
  });
}

const prefs: UsagePreferences = DEFAULT_USAGE_PREFERENCES;

describe("gaugeTone", () => {
  it("turns amber at 80 % used and red at 95 %", () => {
    expect(gaugeTone(79)).toBe("normal");
    expect(gaugeTone(80)).toBe("amber");
    expect(gaugeTone(94)).toBe("amber");
    expect(gaugeTone(95)).toBe("red");
  });
});

describe("pickBoardGauges", () => {
  it("shows the pinned windows as used percent, with their tone", () => {
    const gauges = pickBoardGauges({ hosts: [[claude(31, 96)]], preferences: prefs, max: 4 });
    expect(gauges.map(({ label, usedPct, tone }) => ({ label, usedPct, tone }))).toEqual([
      { label: "5h", usedPct: 31, tone: "normal" },
      { label: "wk", usedPct: 96, tone: "red" },
    ]);
  });

  it("reads a window that reports only the share left as used", () => {
    const codex = report({
      sourceId: "codex",
      sourceLabel: "Codex",
      windows: [{ id: "weekly", label: "Weekly", remainingPct: 12 }],
    });
    expect(pickBoardGauges({ hosts: [[codex]], preferences: prefs, max: 4 })[0]?.usedPct).toBe(88);
  });

  it("shows the same account once across hosts, from the fresher report", () => {
    const older = claude(10, 20, "2026-01-01T00:00:00.000Z");
    const newer = claude(40, 50, "2026-01-01T01:00:00.000Z");
    const gauges = pickBoardGauges({ hosts: [[older], [newer]], preferences: prefs, max: 4 });
    expect(gauges.map((gauge) => gauge.usedPct)).toEqual([40, 50]);
  });

  it("keeps the most used windows over the cap, in pin order, and names their sources", () => {
    const codex = report({
      sourceId: "codex",
      sourceLabel: "Codex",
      windows: [{ id: "weekly", label: "Weekly", shortLabel: "wk", usedPct: 70 }],
    });
    const gauges = pickBoardGauges({ hosts: [[claude(90, 5), codex]], preferences: prefs, max: 2 });
    expect(gauges.map((gauge) => gauge.label)).toEqual(["Claude 5h", "Codex wk"]);
  });
});
