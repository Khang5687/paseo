import type { UsageStoreLimitStep } from "@getpaseo/protocol/usage-store/schemas";
import { describe, expect, test } from "vitest";
import {
  formatAxisDollars,
  layoutLimitChart,
  nearestBar,
  timeTicks,
  viewLimitLogins,
  viewLimitValue,
} from "./limit-value";

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 24, 12).getTime();

/** A step that ended `endedHoursAgo` hours ago. */
function step(
  endedHoursAgo: number,
  costUsd: number | null,
  points = 1,
  rest: { hours?: number; leftPct?: number; agents?: number } = {},
): UsageStoreLimitStep {
  const endMs = NOW - endedHoursAgo * HOUR;
  return {
    startMs: endMs - (rest.hours ?? 1) * HOUR,
    endMs,
    costUsd,
    points,
    leftPct: rest.leftPct ?? 50,
    agents: rest.agents ?? 0,
  };
}

describe("viewLimitValue", () => {
  test("the average is all dollars over all points, not the mean of the bars", () => {
    const { totals } = viewLimitValue([step(2, 100, 1), step(1, 90, 9)], "6h", NOW);
    expect(totals!.valueUsd).toBe(19);
  });

  test("a step with unknown dollars stays out of the average, and its rise still shows", () => {
    const { totals } = viewLimitValue([step(3, 60, 3), step(2, null, 9), step(1, 0, 1)], "6h", NOW);
    expect(totals).toMatchObject({ costUsd: 60, points: 13, pricedPoints: 4, valueUsd: 15 });
  });

  test("only unknown dollars give no average, not $0", () => {
    const { totals } = viewLimitValue([step(2, null, 9)], "6h", NOW);
    expect(totals).toMatchObject({ costUsd: null, valueUsd: null, points: 9, pricedPoints: 0 });
  });

  test("unknown dollars stay out of the change, on both sides and in its 10 points", () => {
    const known = [step(48, 400, 10), step(2, 300, 10)];
    const unknown = [step(47, null, 30), step(1, null, 30)];
    const change = (steps: UsageStoreLimitStep[]) => viewLimitValue(steps, "24h", NOW).changePct;
    expect(change([known[0]!, unknown[0]!, known[1]!, unknown[1]!])).toBe(-25);
    expect(change([known[0]!, step(2, 300, 9), step(1, null, 5)])).toBeNull();
    expect(change([step(48, 400, 9), step(47, null, 5), known[1]!])).toBeNull();
  });

  test("a range holds the steps that end inside it", () => {
    const steps = [step(30, 1), step(6, 2), step(5, 3), step(0, 4)];
    const costs = (range: "6h" | "24h" | "7d") =>
      viewLimitValue(steps, range, NOW).steps.map((entry) => entry.costUsd);
    expect(costs("6h")).toEqual([3, 4]);
    expect(costs("24h")).toEqual([2, 3, 4]);
    expect(costs("7d")).toEqual([1, 2, 3, 4]);
  });

  test("the change is against the 7 days before the range, no further back", () => {
    const steps = [step(9 * 24, 9000, 10), step(48, 400, 10), step(2, 300, 10)];
    expect(viewLimitValue(steps, "24h", NOW).changePct).toBe(-25);
  });

  test("no change with fewer than 10 points on either side", () => {
    expect(viewLimitValue([step(48, 400, 9), step(2, 300, 10)], "24h", NOW).changePct).toBeNull();
    expect(viewLimitValue([step(48, 400, 10), step(2, 300, 9)], "24h", NOW).changePct).toBeNull();
    expect(viewLimitValue([step(48, 0, 10), step(2, 300, 10)], "24h", NOW).changePct).toBeNull();
  });

  test("totals weigh agents by time and take the newest share left", () => {
    const { totals } = viewLimitValue(
      [
        step(2, 10, 1, { hours: 3, agents: 2, leftPct: 60 }),
        step(1, 10, 1, { agents: 6, leftPct: 59 }),
      ],
      "24h",
      NOW,
    );
    expect(totals).toMatchObject({ costUsd: 20, points: 2, leftPct: 59, agents: 3 });
  });

  test("a range without steps has no totals", () => {
    expect(viewLimitValue([step(20, 10)], "6h", NOW)).toMatchObject({ steps: [], totals: null });
  });
});

describe("viewLimitLogins", () => {
  const login = (account: string, steps: UsageStoreLimitStep[]) => ({ account, plan: "", steps });
  const lost = (hoursAgo: number, costUsd: number) => ({ hourMs: NOW - hoursAgo * HOUR, costUsd });

  test("each login keeps its own value, and the most dollars in the range comes first", () => {
    const logins = [
      login("small", [step(30, 900, 100), step(2, 40, 5)]),
      login("idle", []),
      login("big", [step(1, 64, 2)]),
    ];
    const values = (range: "6h" | "7d") =>
      viewLimitLogins({ limit: "claude", steps: [], logins }, range, NOW).logins.map((entry) => [
        entry.login.account,
        entry.view.totals?.valueUsd ?? null,
      ]);
    expect(values("6h")).toEqual([
      ["big", 32],
      ["small", 8],
      ["idle", null],
    ]);
    expect(values("7d")[0]![0]).toBe("small");
  });

  test("dollars without a login are named only above 5% of the range", () => {
    const logins = [login("one", [step(2, 95, 5)])];
    const unknown = (unknownLogin: { hourMs: number; costUsd: number }[]) =>
      viewLimitLogins({ limit: "claude", steps: [], logins, unknownLogin }, "6h", NOW).unknownUsd;
    expect(unknown([lost(3, 5)])).toBeNull();
    expect(unknown([lost(3, 4), lost(1, 2)])).toBe(6);
    // Outside the range: before it, and in the hour still running.
    expect(unknown([lost(7, 50), lost(0, 50)])).toBeNull();
  });
});

describe("layoutLimitChart", () => {
  const layout = (steps: UsageStoreLimitStep[], range: "6h" | "24h" | "7d", width = 600) =>
    layoutLimitChart(viewLimitValue(steps, range, NOW), width, 100);

  test("every bar is an hour wide where its step ended, however long the step was", () => {
    const { bars } = layout([step(4, 40, 1, { hours: 5 }), step(0, 40, 1, { hours: 4 })], "6h");
    // 100 px an hour, 10 px of it gap.
    expect(bars.map((bar) => [bar.x, bar.width])).toEqual([
      [105, 90],
      [505, 90],
    ]);
    // The agents' line does follow the time, from the edge of the plot.
    expect(bars.map((bar) => [bar.line.fromX, bar.line.toX])).toEqual([
      [0, 200],
      [200, 600],
    ]);
  });

  test("too many steps for the width share bars: their dollars over their points", () => {
    const steps = Array.from({ length: 168 }, (_, i) =>
      step(167 - i, i % 2 ? 90 : 10, i % 2 ? 3 : 1),
    );
    const { bars } = layout(steps, "7d", 280);
    // 1.67 px an hour: four hours to a bar.
    expect(bars).toHaveLength(42);
    expect(bars[0]!.step).toMatchObject({ costUsd: 200, points: 8, valueUsd: 25 });
    expect(bars[0]!.step.endMs - bars[0]!.step.startMs).toBe(4 * HOUR);
    const gaps = bars.slice(1).map((bar, i) => bar.x - (bars[i]!.x + bars[i]!.width));
    expect(Math.min(...gaps)).toBeGreaterThan(1.9);
  });

  test("both axes end on a round number, and agents count in whole ones", () => {
    const { dollarTicks, agentTicks } = layout([step(1, 47, 1, { agents: 9 })], "6h");
    expect(dollarTicks).toEqual([0, 20, 40, 60, 80]);
    expect(agentTicks).toEqual([0, 5, 10, 15, 20]);
  });

  test("a step far above the average is cut at the top and says its value", () => {
    const steps = [step(20, 500), ...Array.from({ length: 18 }, (_, i) => step(18 - i, 40))];
    const { bars, dollarTicks } = layout(steps, "24h", 300);
    expect(dollarTicks.at(-1)).toBe(200);
    expect(bars[0]).toMatchObject({ cut: true, labelled: true, height: 100 });
    expect(bars.filter((bar) => bar.labelled)).toHaveLength(1);
    expect(bars[1]!.height).toBe(20);
  });

  test("every bar has its label or none has", () => {
    const steps = [step(5, 40, 1, { hours: 3 }), step(4, 30), step(3, 20)];
    expect(layout(steps, "6h", 600).bars.map((bar) => bar.labelled)).toEqual([true, true, true]);
    expect(layout(steps, "6h", 200).bars.map((bar) => bar.labelled)).toEqual([false, false, false]);
  });

  test("a step of $0 still shows", () => {
    expect(layout([step(2, 0), step(1, 0)], "6h").bars.map((bar) => bar.height)).toEqual([2, 2]);
  });

  test("a step with unknown dollars has no bar and no label, and can be pressed", () => {
    const { bars } = layout([step(4, 40), step(1, null)], "6h");
    expect(bars.map((bar) => [bar.height, bar.labelled])).toEqual([
      [100, true],
      [null, false],
    ]);
    expect(nearestBar(bars, 450)).toBe(1);
  });

  test("a bar shared with an unknown step has the known one's value", () => {
    const { bars } = layout([step(1, 40, 2), step(0, null, 5)], "7d", 280);
    expect(bars).toHaveLength(1);
    expect(bars[0]!.step).toMatchObject({ valueUsd: 20, points: 7, pricedPoints: 2 });
  });

  test("a press lands on the bar under it, or on the nearest one", () => {
    // Bars at 105-195 and 405-495.
    const { bars } = layout([step(4, 40), step(1, 40)], "6h");
    expect([0, 150, 280, 330, 599].map((x) => nearestBar(bars, x))).toEqual([0, 0, 0, 1, 1]);
    expect(nearestBar([], 10)).toBeNull();
  });
});

test("the time axis names whole hours for a day and each day's noon for a week", () => {
  const now = NOW + 20 * 60_000;
  const hours = (range: "6h" | "24h" | "7d", span: number) =>
    timeTicks(range, now - span * HOUR, now).map((tick) => new Date(tick.atMs).getHours());
  expect(hours("6h", 6)).toEqual([8, 10, 12]);
  expect(hours("24h", 24)).toEqual([18, 0, 6, 12]);
  expect(hours("7d", 168)).toEqual([12, 12, 12, 12, 12, 12, 12]);
});

test("axis dollars have cents only when the axis steps in cents", () => {
  expect(formatAxisDollars(1000, 250)).toBe("$1,000");
  expect(formatAxisDollars(5, 2.5)).toBe("$5.00");
});
