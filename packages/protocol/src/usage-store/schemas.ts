import { z } from "zod";

// Fork-only (Khang5687/paseo): the Agent usage page. The daemon reads the usage store, one SQLite
// file another tool fills (agent-home `usage store`), and answers what agents cost, their plan
// limits, their runs, and how long they waited on the owner. Counts, names and dollars only; no chat
// text. Gate every request on `server_info.features.usageStore`, which a daemon sends only while the
// file exists. The daemon also adds the owner's taps to the store (`usage_store.record_taps`,
// `features.usageTaps`). See docs/usage-page.md.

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
  /**
   * The device's IANA time zone ("Asia/Ho_Chi_Minh"), for the Taps tab's time of day. Absent or
   * unknown: UTC.
   */
  timeZone: z.string().max(64).optional(),
});

// Taps: which screens and buttons the owner uses, as fixed names and counts per hour. Never text,
// ids or paths. The enums are the whole allow list: an element with a name this daemon does not
// know is dropped from the list (docs/protocol-compatibility.md), so it is never stored.

/** One per screen opened. */
export const USAGE_TAP_SCREENS = [
  "screen_chat",
  "screen_new_chat",
  "screen_needs_you",
  "screen_sessions",
  "screen_settings",
  "screen_notes",
  "screen_schedules",
  "screen_open_project",
  "screen_saved",
  "screen_spend",
  "screen_agent_usage",
  "screen_plugin",
  "screen_welcome",
  // Fork: the control board (docs/control-board.md). An older daemon drops this element from
  // the batch and keeps the rest.
  "screen_board",
] as const;
export type UsageTapScreen = (typeof USAGE_TAP_SCREENS)[number];

/** A chat became the one on screen. */
export const USAGE_TAP_CHAT_OPENED = "chat_opened";

/** Buttons, each counted once per press wherever it is pressed. */
export const USAGE_TAP_BUTTONS = [
  "send",
  "stop_agent",
  "attach",
  "voice_dictation_start",
  "voice_mode_start",
  "new_chat",
  "archive_chat",
  "permission_answer",
  "questions_send",
  "needs_you_answer",
  "todo_done",
  "command_run",
  "terminal_open",
  "side_question",
] as const;

export const USAGE_TAP_EVENTS = [
  ...USAGE_TAP_SCREENS,
  USAGE_TAP_CHAT_OPENED,
  ...USAGE_TAP_BUTTONS,
] as const;
export const UsageTapEventSchema = z.enum(USAGE_TAP_EVENTS);
export type UsageTapEvent = z.infer<typeof UsageTapEventSchema>;

/** Electron is `desktop`; a browser is `web`. */
export const UsageTapPlatformSchema = z.enum(["ios", "android", "web", "desktop"]);
export type UsageTapPlatform = z.infer<typeof UsageTapPlatformSchema>;

/** Phone-width window, tablet (touch, wider), or a wide window with a mouse. */
export const UsageTapFormSchema = z.enum(["phone", "tablet", "wide"]);
export type UsageTapForm = z.infer<typeof UsageTapFormSchema>;

/** Taps of one name in one hour on one kind of device. */
export const UsageTapCountSchema = z.object({
  /** Start of the UTC hour the taps fell in. */
  hourMs: z.number(),
  event: UsageTapEventSchema,
  platform: UsageTapPlatformSchema,
  form: UsageTapFormSchema,
  count: z.number().int().positive().max(100_000),
});
export type UsageTapCount = z.infer<typeof UsageTapCountSchema>;

/**
 * A batch of taps the app collected for a few seconds. Gate on `server_info.features.usageTaps`.
 * The daemon adds them to the usage store's `taps` table; a host without the store drops them.
 */
export const UsageStoreRecordTapsRequestSchema = z.object({
  type: z.literal("usage_store.record_taps.request"),
  requestId: z.string(),
  taps: z.array(UsageTapCountSchema).max(500),
});

export const UsageStoreRecordTapsResponseSchema = z.object({
  type: z.literal("usage_store.record_taps.response"),
  payload: z.object({
    requestId: z.string(),
    /** Taps kept for the store; 0 when the host has no store. */
    accepted: z.number(),
    error: z.string().nullable(),
  }),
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

/** One tap name's count in a period. */
export const UsageStoreTapTotalSchema = z.object({
  event: z.string(),
  count: z.number(),
});
export type UsageStoreTapTotal = z.infer<typeof UsageStoreTapTotalSchema>;

export const UsageStoreTapPeriodSchema = z.object({
  /** Screen names opened in the period, most first. */
  screens: z.array(UsageStoreTapTotalSchema),
  /** Every tap in the period by the device's hour of day, 24 entries from midnight. */
  hours: z.array(z.number()),
});
export type UsageStoreTapPeriod = z.infer<typeof UsageStoreTapPeriodSchema>;

export const UsageStoreTapsSchema = z.object({
  today: UsageStoreTapPeriodSchema,
  week: UsageStoreTapPeriodSchema,
  month: UsageStoreTapPeriodSchema,
  all: UsageStoreTapPeriodSchema,
  /** Chats opened in each requested day, in the order of `dayStartsMs`. */
  chatDays: z.array(z.object({ startMs: z.number(), chats: z.number() })),
});
export type UsageStoreTaps = z.infer<typeof UsageStoreTapsSchema>;

export const UsageStoreSourceSchema = z.object({
  source: z.string(),
  host: z.string(),
  newest: z.string(),
  collected: z.string(),
  rows: z.number(),
});
export type UsageStoreSource = z.infer<typeof UsageStoreSourceSchema>;

/** A stretch of time in which one login's week limit rose by at least one point (1%). */
export const UsageStoreLimitStepSchema = z.object({
  startMs: z.number(),
  endMs: z.number(),
  /**
   * List-price dollars the login spent on the limit's models in the stretch; null when the store
   * holds no such request, so whatever raised the limit was not recorded.
   */
  costUsd: z.number().nullable(),
  /** How far the limit rose, in points; at least 1. */
  points: z.number(),
  /** Share of the limit left at the end. */
  leftPct: z.number(),
  /** Finished agent runs on the limit's models at work at once, of all logins; the stretch's mean. */
  agents: z.number(),
});
export type UsageStoreLimitStep = z.infer<typeof UsageStoreLimitStepSchema>;

/** What one login's week limit bought, oldest step first, over the last 14 days. */
export const UsageStoreLimitLoginSchema = z.object({
  /** The store's account label. */
  account: z.string(),
  /** "Max 20x"; empty when the store does not know it. */
  plan: z.string(),
  steps: z.array(UsageStoreLimitStepSchema),
});
export type UsageStoreLimitLogin = z.infer<typeof UsageStoreLimitLoginSchema>;

/** One week limit, login by login. */
export const UsageStoreLimitValueSchema = z.object({
  /** `fable` is the Claude plan's own week limit for Fable; `claude` counts every Claude model. */
  limit: z.enum(["claude", "fable", "chatgpt"]),
  /** Always empty; daemons without `logins` sent all logins added up, which says nothing. */
  steps: z.array(UsageStoreLimitStepSchema),
  /** Empty when the store does not say which login paid for any request of this plan. */
  logins: z.array(UsageStoreLimitLoginSchema).optional(),
  /** Dollars on the limit's models per hour that no login with readings can be charged for. */
  unknownLogin: z.array(z.object({ hourMs: z.number(), costUsd: z.number() })).optional(),
});
export type UsageStoreLimitValue = z.infer<typeof UsageStoreLimitValueSchema>;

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
  /** Sent by daemons with `features.usageTaps`. */
  taps: UsageStoreTapsSchema.optional(),
  /** One entry per week limit in the store. Absent from daemons that do not work it out. */
  limitValue: z.array(UsageStoreLimitValueSchema).optional(),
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
