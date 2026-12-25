import { chatListState, type ListedHost } from "@/needs-you/model";
import type { UsageStoreReportState } from "./use-usage-store-report";
import type {
  UsageStoreAmount,
  UsageStoreLimit,
  UsageStorePeriod,
  UsageStoreReport,
  UsageStoreRunDay,
  UsageStoreTapTotal,
  UsageStoreTaps,
} from "@getpaseo/protocol/usage-store/schemas";

export type UsageStoreTab = "agents" | "runs" | "taps";

/** The days the Runs tab shows: today and the six before it. */
export const RUN_DAYS = 7;

export interface UsageStoreRangeStarts {
  todayStartMs: number;
  weekStartMs: number;
  monthStartMs: number;
  /** Local midnights, oldest first, today last. */
  dayStartsMs: number[];
}

/**
 * The range starts in this device's time zone: midnight today, Monday this week, the 1st of this
 * month, and each of the last seven days. Built from calendar dates, so a day with a clock change
 * still starts at its own midnight.
 */
export function usageStoreRangeStarts(now: Date): UsageStoreRangeStarts {
  const year = now.getFullYear();
  const month = now.getMonth();
  const date = now.getDate();
  const today = new Date(year, month, date);
  const daysSinceMonday = (today.getDay() + 6) % 7;
  return {
    todayStartMs: today.getTime(),
    weekStartMs: new Date(year, month, date - daysSinceMonday).getTime(),
    monthStartMs: new Date(year, month, 1).getTime(),
    dayStartsMs: Array.from({ length: RUN_DAYS }, (_, index) =>
      new Date(year, month, date - (RUN_DAYS - 1 - index)).getTime(),
    ),
  };
}

/** "$6.20", "$0.04", "$2,517": dollars with cents below $100, thousands grouped. */
export function formatDollars(amount: number): string {
  if (amount >= 100) return `$${Math.round(amount).toLocaleString("en-US")}`;
  return `$${amount.toFixed(2)}`;
}

/** "950", "12k", "3.4M", "1.2B". */
export function formatTokenCount(tokens: number): string {
  const steps: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "k"],
  ];
  for (const [size, suffix] of steps) {
    if (tokens >= size) {
      const value = tokens / size;
      return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10}${suffix}`;
    }
  }
  return String(Math.round(tokens));
}

/** "45 s", "4 min", "6 h 10 m", "2 d 3 h". */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} m`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

export interface UsageAccountCard {
  /** The store's account label; empty when the collector did not know it. */
  account: string;
  /** Providers whose limits name this account, e.g. "claude". */
  providers: string[];
  amount: UsageStoreAmount;
  fiveHour: UsageStoreLimit | null;
  week: UsageStoreLimit | null;
}

const EMPTY_AMOUNT: UsageStoreAmount = { costUsd: 0, requests: 0, tokens: 0 };

/**
 * One card per account: what it cost in the period beside its plan limits. Accounts with a limit
 * but no cost in the period show too, so a plan's bars never vanish on a quiet day. Biggest cost
 * first; the unknown account last.
 */
export function buildAccountCards(
  accountRows: UsageStoreReport["periods"]["all"]["account"],
  limits: readonly UsageStoreLimit[],
): UsageAccountCard[] {
  const cards = new Map<string, UsageAccountCard>();
  const card = (account: string) => {
    let entry = cards.get(account);
    if (!entry) {
      entry = { account, providers: [], amount: EMPTY_AMOUNT, fiveHour: null, week: null };
      cards.set(account, entry);
    }
    return entry;
  };
  for (const row of accountRows) {
    card(row.key).amount = { costUsd: row.costUsd, requests: row.requests, tokens: row.tokens };
  }
  for (const limit of limits) {
    const entry = card(limit.account);
    if (!entry.providers.includes(limit.provider)) entry.providers.push(limit.provider);
    // Two providers under one account label: the newest snapshot, then the fuller one.
    const newer = (current: UsageStoreLimit | null) =>
      current === null ||
      limit.at > current.at ||
      (limit.at === current.at && limit.usedPct > current.usedPct);
    if (limit.window === "5h" && newer(entry.fiveHour)) entry.fiveHour = limit;
    else if (limit.window === "week" && newer(entry.week)) entry.week = limit;
  }
  return [...cards.values()].sort(
    (a, b) =>
      Number(a.account === "") - Number(b.account === "") ||
      b.amount.costUsd - a.amount.costUsd ||
      a.account.localeCompare(b.account),
  );
}

export interface UsageRunsSummary {
  runs: number;
  failed: number;
  /** The tallest day, for the chart's scale. */
  maxRuns: number;
}

export function summarizeRunDays(days: readonly UsageStoreRunDay[]): UsageRunsSummary {
  let runs = 0;
  let failed = 0;
  let maxRuns = 0;
  for (const day of days) {
    runs += day.runs;
    failed += day.failed;
    maxRuns = Math.max(maxRuns, day.runs);
  }
  return { runs, failed, maxRuns };
}

export interface UsageTapsSummary {
  /** Screens opened in the period, most first. */
  screens: readonly UsageStoreTapTotal[];
  /** Every tap in the period by hour of day, midnight first. */
  hours: readonly number[];
  /** All taps in the period. */
  taps: number;
  /** Chats opened over the days shown, which do not follow the period. */
  chats: number;
  maxScreen: number;
  maxHour: number;
  maxChats: number;
}

/** What the Taps tab shows for one period. */
export function summarizeTaps(taps: UsageStoreTaps, period: UsageStorePeriod): UsageTapsSummary {
  const { screens, hours } = taps[period];
  let total = 0;
  let maxHour = 0;
  for (const count of hours) {
    total += count;
    maxHour = Math.max(maxHour, count);
  }
  let chats = 0;
  let maxChats = 0;
  for (const day of taps.chatDays) {
    chats += day.chats;
    maxChats = Math.max(maxChats, day.chats);
  }
  return {
    screens,
    hours,
    taps: total,
    chats,
    maxScreen: screens[0]?.count ?? 0,
    maxHour,
    maxChats,
  };
}

/** The translation key of a screen's name: `screen_needs_you` → `needs_you`. */
export function tapScreenKey(event: string): string {
  return event.startsWith("screen_") ? event.slice("screen_".length) : event;
}

/** A bar's share of the biggest one, in percent; a bar that has anything shows at least a sliver. */
export function barPercent(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0;
  return Math.max(2, Math.round((value / max) * 100));
}

/** The newest time any source was collected, or null when the store lists none. */
export function newestCollected(report: UsageStoreReport): string | null {
  let newest: string | null = null;
  for (const source of report.sources) {
    if (source.collected && (newest === null || source.collected > newest)) {
      newest = source.collected;
    }
  }
  return newest;
}

/** What the usage page says instead of numbers. */
export type UsageStoreStatus =
  | { kind: "loading" }
  | { kind: "failed" }
  /** These hosts are away, and one of them may have the numbers. */
  | { kind: "away"; hosts: string[] }
  /** Every host answered and none has the usage store. */
  | { kind: "none" };

/** Null while there are numbers to show. "No numbers yet" waits until every host has answered. */
export function usageStoreStatus(input: {
  report: Pick<UsageStoreReportState, "host" | "report" | "loading" | "failed">;
  hosts: readonly ListedHost[];
  hostListLoaded: boolean;
}): UsageStoreStatus | null {
  const { host, report, loading, failed } = input.report;
  if (report) return failed ? { kind: "failed" } : null;
  if (host && loading) return { kind: "loading" };
  if (host && failed) return { kind: "failed" };
  if (host) return { kind: "none" };
  const { whenEmpty, away } = chatListState(input.hosts, input.hostListLoaded);
  if (whenEmpty === "loading") return { kind: "loading" };
  return away.length > 0 ? { kind: "away", hosts: away } : { kind: "none" };
}
