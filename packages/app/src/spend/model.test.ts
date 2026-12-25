import { assert as assertProperty, constantFrom, integer, property } from "fast-check";
import { describe, expect, it } from "vitest";
import type { SpendChat } from "@getpaseo/protocol/spend/schemas";
import {
  buildSpendView,
  describeSpendAnswer,
  parseSpendAmount,
  parseSpendWindow,
  spendPeriodStarts,
  type SpendHostReport,
} from "./model";

function chat(input: Partial<SpendChat> & { agentId: string }): SpendChat {
  return {
    title: input.agentId,
    workspaceId: null,
    projectId: null,
    projectName: null,
    archived: false,
    todayUsd: 0,
    weekUsd: 0,
    ...input,
  };
}

function cents(usd: number): number {
  return Math.round(usd * 100) / 100;
}

describe("spendPeriodStarts", () => {
  it("starts today at local midnight and the week on Monday", () => {
    // Wednesday 3 December 2026, mid-afternoon.
    const starts = spendPeriodStarts(new Date(2026, 11, 3, 15, 20));
    expect(starts.todayStartMs).toBe(new Date(2026, 11, 3).getTime());
    expect(starts.weekStartMs).toBe(new Date(2026, 10, 30).getTime());
  });

  it("on a Sunday the week still began the Monday before", () => {
    const starts = spendPeriodStarts(new Date(2026, 11, 6, 9, 0));
    expect(starts.weekStartMs).toBe(new Date(2026, 10, 30).getTime());
  });
});

describe("buildSpendView", () => {
  const reports: SpendHostReport[] = [
    {
      serverId: "omen",
      unknownToday: 1,
      unknownWeek: 2,
      chats: [
        chat({
          agentId: "a",
          projectId: "paseo",
          projectName: "Paseo",
          todayUsd: 5.8,
          weekUsd: 33,
        }),
        chat({
          agentId: "b",
          projectId: "paseo",
          projectName: "Paseo",
          todayUsd: 4.1,
          weekUsd: 4.1,
        }),
        chat({
          agentId: "c",
          projectId: "fretz",
          projectName: "Fretz",
          archived: true,
          todayUsd: 0,
          weekUsd: 40,
        }),
      ],
    },
    {
      serverId: "mac",
      unknownToday: 0,
      unknownWeek: 1,
      chats: [chat({ agentId: "d", projectId: "paseo", projectName: "Paseo", todayUsd: 1 })],
    },
  ];

  it("groups by host and project, biggest first, and leaves out what spent nothing", () => {
    const today = buildSpendView(reports, "today");
    expect(today.totalUsd).toBeCloseTo(10.9);
    expect(today.unknownChats).toBe(1);
    expect(today.projects.map((row) => [row.key, cents(row.usd)])).toEqual([
      ["omen:paseo", 9.9],
      ["mac:paseo", 1],
    ]);
    expect(today.projects[0]?.chats.map((row) => row.agentId)).toEqual(["a", "b"]);
  });

  it("counts archived chats in the week", () => {
    const week = buildSpendView(reports, "week");
    expect(week.unknownChats).toBe(3);
    expect(week.projects.map((row) => [row.key, cents(row.usd)])).toEqual([
      ["omen:fretz", 40],
      ["omen:paseo", 37.1],
    ]);
    expect(week.projects[0]?.chats[0]).toMatchObject({ agentId: "c", archived: true });
  });
});

describe("describeSpendAnswer", () => {
  it("waits while computers still answer, and never calls that not known", () => {
    const asked = {
      reports: [],
      loading: true,
      awayHosts: [],
      failedHosts: [],
      unsupportedHosts: [],
    };
    const nothing = buildSpendView([], "today");
    expect(describeSpendAnswer(asked, nothing)).toBe("loading");
    expect(describeSpendAnswer({ ...asked, loading: false }, nothing)).toBe("unknown");
  });
});

describe("settings input", () => {
  it.each([
    ["5", 5],
    ["$7.5", 7.5],
    ["1,5", 1.5],
    ["1,500", 1500],
    ["1.500,50", 1500.5],
    ["1,5,5", null],
    [" 2.345 ", 2.35],
    ["0", null],
    ["-3", null],
    ["abc", null],
    ["", null],
  ])("amount %j reads as %j", (text, expected) => {
    expect(parseSpendAmount(text)).toBe(expected);
  });

  it.each([
    ["60", 60],
    ["1", 1],
    ["1.5", null],
    ["0", null],
    ["", null],
  ])("window %j reads as %j", (text, expected) => {
    expect(parseSpendWindow(text)).toBe(expected);
  });
});

/** The ways people write the same dollars, with a dot or a comma before the cents. */
const WRITTEN = {
  "2.50": (whole: string, part: string) => `${whole}.${part}`,
  "2,50": (whole: string, part: string) => `${whole},${part}`,
  "1,234.50": (whole: string, part: string) => `${groupThousands(whole, ",")}.${part}`,
  "1.234,50": (whole: string, part: string) => `${groupThousands(whole, ".")},${part}`,
  "$ 2,50": (whole: string, part: string) => ` $ ${whole},${part} `,
} as const;

function groupThousands(whole: string, mark: string): string {
  return whole.replace(/\B(?=(\d{3})+$)/g, mark);
}

it("rule: the spend warning takes the amount he typed, with a comma or a dot before the cents", () => {
  assertProperty(
    property(
      integer({ min: 1, max: 9_999_999 }),
      constantFrom(...(Object.keys(WRITTEN) as (keyof typeof WRITTEN)[])),
      constantFrom(1, 2),
      (typedCents, style, digits) => {
        const amount = digits === 1 ? Math.ceil(typedCents / 10) * 10 : typedCents;
        const whole = String(Math.floor(amount / 100));
        const part = String(amount % 100)
          .padStart(2, "0")
          .slice(0, digits);
        expect(parseSpendAmount(WRITTEN[style](whole, part))).toBe(amount / 100);
      },
    ),
    { numRuns: 100 },
  );
});
