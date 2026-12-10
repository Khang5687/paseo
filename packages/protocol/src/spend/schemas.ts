import { z } from "zod";

// Fork-only (Khang5687/paseo): spend. The daemon records what each chat spends from the cost its
// provider reports, answers the Spend page, warns once when one chat spends fast, and pauses a
// chat after its turn. Gate every request on `server_info.features.spend`; upstream daemons never
// send it. See docs/spend.md.

/**
 * The spend of every chat that spent in the last week. The app picks the range starts in its own
 * time zone: the start of today and the start of this week, in ms.
 */
export const SpendGetReportRequestSchema = z.object({
  type: z.literal("spend.get_report.request"),
  requestId: z.string(),
  todayStartMs: z.number(),
  weekStartMs: z.number(),
});

export const SpendChatSchema = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  workspaceId: z.string().nullable(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  archived: z.boolean(),
  todayUsd: z.number(),
  weekUsd: z.number(),
});

export type SpendChat = z.infer<typeof SpendChatSchema>;

export const SpendGetReportResponseSchema = z.object({
  type: z.literal("spend.get_report.response"),
  payload: z.object({
    requestId: z.string(),
    chats: z.array(SpendChatSchema),
    // Chats that worked in the range but whose provider reports no cost: unknown, not $0.
    unknownToday: z.number().int().nonnegative(),
    unknownWeek: z.number().int().nonnegative(),
    error: z.string().nullable(),
  }),
});

/**
 * Pauses a chat after its current turn, or resumes it. While paused nothing starts a new turn on
 * it but the owner's own message, which also resumes it.
 */
export const AgentPauseSetRequestSchema = z.object({
  type: z.literal("agent.pause.set.request"),
  requestId: z.string(),
  agentId: z.string(),
  paused: z.boolean(),
});

export const AgentPauseSetResponseSchema = z.object({
  type: z.literal("agent.pause.set.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    paused: z.boolean(),
    error: z.string().nullable(),
  }),
});

/**
 * The spend warning, per host, in the daemon config. Every field is optional; the daemon fills
 * the defaults ($5 in 60 minutes, on, nothing muted).
 */
export const SpendWarningConfigSchema = z.object({
  enabled: z.boolean().optional(),
  amountUsd: z.number().positive().optional(),
  windowMinutes: z.number().int().positive().optional(),
  mutedProjectIds: z.array(z.string()).optional(),
});

export type SpendWarningConfig = z.infer<typeof SpendWarningConfigSchema>;

export interface ResolvedSpendWarningConfig {
  enabled: boolean;
  amountUsd: number;
  windowMinutes: number;
  mutedProjectIds: string[];
}

export const SPEND_WARNING_DEFAULTS: ResolvedSpendWarningConfig = {
  enabled: true,
  amountUsd: 5,
  windowMinutes: 60,
  mutedProjectIds: [],
};

export function resolveSpendWarningConfig(
  config: SpendWarningConfig | undefined,
): ResolvedSpendWarningConfig {
  return {
    enabled: config?.enabled ?? SPEND_WARNING_DEFAULTS.enabled,
    amountUsd: config?.amountUsd ?? SPEND_WARNING_DEFAULTS.amountUsd,
    windowMinutes: config?.windowMinutes ?? SPEND_WARNING_DEFAULTS.windowMinutes,
    mutedProjectIds: config?.mutedProjectIds ?? SPEND_WARNING_DEFAULTS.mutedProjectIds,
  };
}

/** "1 hour", "2 hours", "30 min", "90 min": the window as the push and Settings say it. */
export function formatSpendWindow(windowMinutes: number): string {
  if (windowMinutes >= 60 && windowMinutes % 60 === 0) {
    const hours = windowMinutes / 60;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  return `${windowMinutes} min`;
}

/** "$6.20", "$0.04", "$120": dollars with cents below $100. */
export function formatUsd(amount: number): string {
  if (amount >= 100) return `$${Math.round(amount)}`;
  return `$${amount.toFixed(2)}`;
}
