import { z } from "zod";

// Fork-only (Khang5687/paseo): the Agent usage page. The daemon reads the usage store, one SQLite
// file another tool fills (agent-home `usage store`), and answers what agents cost, their plan
// limits, their runs, and how long they waited on the owner. Counts, names and dollars only; no chat
// text. Gate every request on `server_info.features.usageStore`, which a daemon sends only while the
// file exists. See docs/usage-page.md.

/**
 * The app picks every range start in its own time zone: today, this week (Monday), this month, and
 * the start of each of the last 7 days, oldest first, for the Runs tab.
 */
export const UsageStoreGetReportRequestSchema = z.object({
  type: z.literal("usage_store.get_report.request"),
  requestId: z.string(),
  todayStartMs: z.number(),
  weekStartMs: z.number(),
  monthStartMs: z.number(),
  dayStartsMs: z.array(z.number()).max(31),
});

export const UsageStorePeriodSchema = z.enum(["today", "week", "month", "all"]);
export type UsageStorePeriod = z.infer<typeof UsageStorePeriodSchema>;

export const UsageStoreSplitSchema = z.enum(["tool", "project", "agent", "model", "account"]);
export type UsageStoreSplit = z.infer<typeof UsageStoreSplitSchema>;

export const UsageStoreAmountSchema = z.object({
  costUsd: z.number(),
  requests: z.number(),
  /** Input, output, cache read and cache write together. */
  tokens: z.number(),
});
export type UsageStoreAmount = z.infer<typeof UsageStoreAmountSchema>;

export const UsageStoreRowSchema = UsageStoreAmountSchema.extend({
  /** The store's own value; empty when the collector did not know it. */
  key: z.string(),
});
export type UsageStoreRow = z.infer<typeof UsageStoreRowSchema>;

/** One period: the total and each split, every split's rows biggest cost first. */
export const UsageStoreBreakdownSchema = z.object({
  total: UsageStoreAmountSchema,
  tool: z.array(UsageStoreRowSchema),
  project: z.array(UsageStoreRowSchema),
  agent: z.array(UsageStoreRowSchema),
  model: z.array(UsageStoreRowSchema),
  account: z.array(UsageStoreRowSchema),
});
export type UsageStoreBreakdown = z.infer<typeof UsageStoreBreakdownSchema>;

/** The newest snapshot of one plan limit. */
export const UsageStoreLimitSchema = z.object({
  provider: z.string(),
  account: z.string(),
  /** "5h" or "week" as the store has it. */
  window: z.string(),
  usedPct: z.number(),
  /** ISO time, or empty when unknown. */
  resetsAt: z.string(),
  /** ISO time of the snapshot. */
  at: z.string(),
});
export type UsageStoreLimit = z.infer<typeof UsageStoreLimitSchema>;

export const UsageStoreFailedRunSchema = z.object({
  id: z.string(),
  agent: z.string(),
  job: z.string(),
  model: z.string(),
  outcome: z.string(),
  started: z.string(),
  durationS: z.number(),
});
export type UsageStoreFailedRun = z.infer<typeof UsageStoreFailedRunSchema>;

/** Runs that started in one of the requested days. */
export const UsageStoreRunDaySchema = z.object({
  startMs: z.number(),
  runs: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  /** Longest first. */
  failedRuns: z.array(UsageStoreFailedRunSchema),
});
export type UsageStoreRunDay = z.infer<typeof UsageStoreRunDaySchema>;

export const UsageStoreWaitSchema = z.object({
  project: z.string(),
  question: z.string(),
  agent: z.string(),
  asked: z.string(),
  /** Empty while the question is still open. */
  answered: z.string(),
  /** Seconds from asked to answered, or to now while open. */
  waitedS: z.number(),
});
export type UsageStoreWait = z.infer<typeof UsageStoreWaitSchema>;

export const UsageStoreSourceSchema = z.object({
  source: z.string(),
  host: z.string(),
  newest: z.string(),
  collected: z.string(),
  rows: z.number(),
});
export type UsageStoreSource = z.infer<typeof UsageStoreSourceSchema>;

export const UsageStoreReportSchema = z.object({
  periods: z.object({
    today: UsageStoreBreakdownSchema,
    week: UsageStoreBreakdownSchema,
    month: UsageStoreBreakdownSchema,
    all: UsageStoreBreakdownSchema,
  }),
  limits: z.array(UsageStoreLimitSchema),
  runs: z.object({
    days: z.array(UsageStoreRunDaySchema),
    /** Median length of the runs in the requested days, or null with none. */
    typicalRunS: z.number().nullable(),
  }),
  waits: z.object({
    /** Median seconds to answer, over questions answered in the requested days; null with none. */
    answeredMedianS: z.number().nullable(),
    /** Questions still open now. */
    open: z.number(),
    /** How long the oldest open question has waited; null with none open. */
    oldestOpenS: z.number().nullable(),
    /** Longest first, at most 10: answered in the requested days, or still open. */
    longest: z.array(UsageStoreWaitSchema),
  }),
  sources: z.array(UsageStoreSourceSchema),
});
export type UsageStoreReport = z.infer<typeof UsageStoreReportSchema>;

export const UsageStoreGetReportResponseSchema = z.object({
  type: z.literal("usage_store.get_report.response"),
  payload: z.object({
    requestId: z.string(),
    report: UsageStoreReportSchema.nullable(),
    error: z.string().nullable(),
  }),
});
