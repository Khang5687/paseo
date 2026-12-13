import { describe, expect, it } from "vitest";
import type { SpendChat } from "@getpaseo/protocol/spend/schemas";
import {
  buildSpendView,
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

describe("settings input", () => {
  it.each([
    ["5", 5],
    ["$7.5", 7.5],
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
