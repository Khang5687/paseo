import { z } from "zod";

// Fork-only. An Android app gets a chat ready when a push says that it needs the owner, and
// tells the host that sent the push what the work cost. See docs/ready-at-push.md.

/** One piece of work. An entry comes again when more of it is known; the last one counts. */
export const ReadyAtPushEntrySchema = z.object({
  id: z.string(),
  agentId: z.string(),
  /** The phone's model. */
  device: z.string(),
  /** Start of the work, by the phone's clock. */
  at: z.number(),
  /** ready, too long, opened, stopped by Android, or cut off (Android ended the app). */
  outcome: z.string(),
  workedMs: z.number().optional(),
  cpuMs: z.number().optional(),
  charging: z.boolean(),
  /** Percent. */
  batteryBefore: z.number().optional(),
  batteryAfter: z.number().optional(),
  /** Millionths of an ampere hour left in the battery, where the phone can tell. */
  chargeBefore: z.number().optional(),
  chargeAfter: z.number().optional(),
  /** same (a tap for this chat), other (a tap for something else) or icon. Absent: not opened yet. */
  opened: z.string().optional(),
  openedAfterMs: z.number().optional(),
  /** The window got the screen that was built. */
  used: z.boolean().optional(),
  /** The app was open in the background and loaded the chat's news. Absent: it was closed. */
  alive: z.boolean().optional(),
});
export type ReadyAtPushEntry = z.infer<typeof ReadyAtPushEntrySchema>;

/** Gate on `server_info.features.readyAtPushLog`. */
export const ReadyAtPushRecordRequestSchema = z.object({
  type: z.literal("ready_at_push.record.request"),
  requestId: z.string(),
  entries: z.array(ReadyAtPushEntrySchema).max(500),
});

export const ReadyAtPushRecordResponseSchema = z.object({
  type: z.literal("ready_at_push.record.response"),
  payload: z.object({
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});
