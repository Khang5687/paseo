import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  property,
  record,
} from "fast-check";
import { describe, expect, it } from "vitest";
import type { UsageStoreLimit, UsageStoreTaps } from "@getpaseo/protocol/usage-store/schemas";
import {
  barPercent,
  buildAccountCards,
  formatDollars,
  formatDuration,
  formatTokenCount,
  summarizeRunDays,
  summarizeTaps,
  tapScreenKey,
  usageStoreRangeStarts,
  usageStoreStatus,
} from "./model";

function limit(overrides: Partial<UsageStoreLimit>): UsageStoreLimit {
  return {
    provider: "claude",
    account: "work",
    window: "5h",
    usedPct: 10,
    resetsAt: "",
    at: "2026-12-10T10:00:00Z",
    ...overrides,
  };
}

const NO_REPORT = { host: null, report: null, loading: false, failed: false };
const usageHost = constantFrom(
  { state: "answered", status: "online" as const, connectingFirst: false, listed: true },
  { state: "greeting", status: "online" as const, connectingFirst: false, listed: false },
  { state: "connecting", status: "connecting" as const, connectingFirst: true, listed: false },
  { state: "away", status: "offline" as const, connectingFirst: false, listed: false },
);

it("rule: the usage page says there is nothing only after every computer has answered", () => {
  assertProperty(
    property(
      array(record({ host: usageHost, label: constantFrom("Omen", "Mac") }), { maxLength: 4 }),
      boolean(),
      (entries, hostListLoaded) => {
        const hosts = entries.map(({ host, label }) => ({ ...host, label }));
        const status = usageStoreStatus({ report: NO_REPORT, hosts, hostListLoaded });
        const allAnswered = hostListLoaded && hosts.every((host) => host.state === "answered");
        expect(status?.kind === "none").toBe(allAnswered);
      },
    ),
  );
});

describe("usageStoreStatus", () => {
  const omen = { label: "Omen", connectingFirst: false, listed: true } as const;

  it("says which computer is away", () => {
    const hosts = [{ ...omen, status: "offline" as const, listed: false }];
    expect(usageStoreStatus({ report: NO_REPORT, hosts, hostListLoaded: true })).toEqual({
      kind: "away",
      hosts: ["Omen"],
    });
  });

  it("loads, fails and shows the numbers of the computer that has them", () => {
    const hosts = [{ ...omen, status: "online" as const }];
    const host = { serverId: "omen", label: "Omen" };
    const read = (report: Parameters<typeof usageStoreStatus>[0]["report"]) =>
      usageStoreStatus({ report, hosts, hostListLoaded: true });
    expect(read({ ...NO_REPORT, host, loading: true })).toEqual({ kind: "loading" });
    expect(read({ ...NO_REPORT, host, failed: true })).toEqual({ kind: "failed" });
    const report = {} as NonNullable<Parameters<typeof read>[0]["report"]>;
    expect(read({ ...NO_REPORT, host, report })).toBeNull();
  });
});

describe("usageStoreRangeStarts", () => {
  it("starts today at midnight, the week on Monday and the month on the 1st", () => {
    // Thursday 2026-12-10, mid-afternoon.
    const starts = usageStoreRangeStarts(new Date(2026, 11, 10, 15, 30));
    expect(starts.todayStartMs).toBe(new Date(2026, 11, 10).getTime());
    expect(starts.weekStartMs).toBe(new Date(2026, 11, 7).getTime());
    expect(starts.monthStartMs).toBe(new Date(2026, 11, 1).getTime());
  });

  it("starts the week six days back on a Sunday", () => {
    const starts = usageStoreRangeStarts(new Date(2026, 11, 13, 9));
    expect(starts.weekStartMs).toBe(new Date(2026, 11, 7).getTime());
  });

  it("lists the last seven midnights oldest first, across a month end", () => {
    const starts = usageStoreRangeStarts(new Date(2026, 11, 2, 1));
    expect(starts.dayStartsMs).toEqual([
      new Date(2026, 10, 26).getTime(),
      new Date(2026, 10, 27).getTime(),
      new Date(2026, 10, 28).getTime(),
      new Date(2026, 10, 29).getTime(),
      new Date(2026, 10, 30).getTime(),
      new Date(2026, 11, 1).getTime(),
      new Date(2026, 11, 2).getTime(),
    ]);
  });
});

describe("formatting", () => {
  it("shows cents below $100 and groups thousands above", () => {
    expect(formatDollars(0.04)).toBe("$0.04");
    expect(formatDollars(99.5)).toBe("$99.50");
    expect(formatDollars(2517.4)).toBe("$2,517");
  });

  it("shortens token counts", () => {
    expect(formatTokenCount(950)).toBe("950");
    expect(formatTokenCount(1_250)).toBe("1.3k");
    expect(formatTokenCount(3_400_000)).toBe("3.4M");
    expect(formatTokenCount(12_000_000_000)).toBe("12B");
  });

  it("writes durations the way the page reads them", () => {
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(240)).toBe("4 min");
    expect(formatDuration(6 * 3600 + 10 * 60)).toBe("6 h 10 m");
    expect(formatDuration(51 * 3600)).toBe("2 d 3 h");
  });
});

describe("buildAccountCards", () => {
  it("joins cost and limits per account, biggest cost first, unknown last", () => {
    const cards = buildAccountCards(
      [
        { key: "", costUsd: 900, requests: 1, tokens: 1 },
        { key: "home", costUsd: 20, requests: 1, tokens: 1 },
        { key: "work", costUsd: 300, requests: 1, tokens: 1 },
      ],
      [
        limit({ account: "work", window: "5h", usedPct: 42 }),
        limit({ account: "work", window: "week", usedPct: 61 }),
        limit({ account: "spare", provider: "codex", window: "week", usedPct: 5 }),
      ],
    );
    expect(cards.map((card) => card.account)).toEqual(["work", "home", "spare", ""]);
    expect(cards[0]?.fiveHour?.usedPct).toBe(42);
    expect(cards[0]?.week?.usedPct).toBe(61);
    expect(cards[1]?.fiveHour).toBeNull();
    // An account with limits but nothing spent still shows its bars.
    expect(cards[2]).toMatchObject({ providers: ["codex"], amount: { costUsd: 0 } });
  });

  it("keeps the newest snapshot when two providers share an account label", () => {
    const [card] = buildAccountCards(
      [],
      [
        limit({ provider: "claude", usedPct: 80, at: "2026-12-10T09:00:00Z" }),
        limit({ provider: "codex", usedPct: 30, at: "2026-12-10T11:00:00Z" }),
      ],
    );
    expect(card?.fiveHour?.provider).toBe("codex");
    expect(card?.providers).toEqual(["claude", "codex"]);
  });
});

describe("runs", () => {
  it("sums days and finds the tallest", () => {
    const day = (runs: number, failed: number) => ({ startMs: 0, runs, failed, failedRuns: [] });
    expect(summarizeRunDays([day(3, 1), day(10, 0), day(0, 0)])).toEqual({
      runs: 13,
      failed: 1,
      maxRuns: 10,
    });
  });

  it("scales bars to the biggest and keeps a sliver for small ones", () => {
    expect(barPercent(50, 100)).toBe(50);
    expect(barPercent(1, 1000)).toBe(2);
    expect(barPercent(0, 100)).toBe(0);
    expect(barPercent(5, 0)).toBe(0);
  });
});

describe("taps", () => {
  const period = (screens: { event: string; count: number }[], hours: number[]) => ({
    screens,
    hours,
  });
  const hours = (pairs: Record<number, number>) =>
    Array.from({ length: 24 }, (_, hour) => pairs[hour] ?? 0);
  const taps: UsageStoreTaps = {
    today: period([], hours({})),
    week: period(
      [
        { event: "screen_chat", count: 12 },
        { event: "screen_needs_you", count: 4 },
      ],
      hours({ 9: 10, 21: 6 }),
    ),
    month: period([], hours({})),
    all: period([], hours({})),
    chatDays: [0, 3, 1, 0, 0, 7, 2].map((chats, index) => ({ startMs: index, chats })),
  };

  it("shows the period's screens and hours, and chats over the days shown", () => {
    expect(summarizeTaps(taps, "week")).toMatchObject({
      taps: 16,
      maxHour: 10,
      maxScreen: 12,
      chats: 13,
      maxChats: 7,
    });
  });

  it("an empty period still has the days' chats", () => {
    expect(summarizeTaps(taps, "today")).toMatchObject({
      screens: [],
      taps: 0,
      maxScreen: 0,
      chats: 13,
    });
  });

  it("turns a screen name into its translation key", () => {
    expect(tapScreenKey("screen_needs_you")).toBe("needs_you");
    expect(tapScreenKey("send")).toBe("send");
  });
});
