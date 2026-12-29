import { z } from "zod";

// Fork-only (Khang5687/paseo): "Tell the agent when it ends", the switch on the Run box. The
// chat's host keeps the switch, watches the run and sends the chat one message when it ends; the
// host the command runs on only says how a run ended. Gate every request on
// `server_info.features.runTells`. See docs/run-tells.md.

/** One block's switch, newest state per block. Travels on the agent (`runTells`). */
export const AgentRunTellSchema = z.object({
  /** The message and block the run starts from (`codeRunFenceHash`). */
  block: z.string(),
  tell: z.boolean(),
  /** The run the state is about; absent before the block's next run starts. */
  runId: z.string().optional(),
  /** The agent got the message about `runId`. Nothing changes it after that. */
  told: z.boolean().optional(),
  at: z.string(),
});

export type AgentRunTell = z.infer<typeof AgentRunTellSchema>;

/** Turns a block's switch. With `run`, for a command that is starting or running. */
export const AgentRunTellSetRequestSchema = z.object({
  type: z.literal("agent.run_tell.set.request"),
  requestId: z.string(),
  agentId: z.string(),
  block: z.string(),
  tell: z.boolean(),
  run: z
    .object({
      runId: z.string(),
      terminalId: z.string(),
      // The host the command runs on; absent when it is the chat's own.
      serverId: z.string().optional(),
      // The command as it was started; absent for a run another device started and edited.
      command: z.string().optional(),
    })
    .optional(),
});

export const AgentRunTellSetResponseSchema = z.object({
  type: z.literal("agent.run_tell.set.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    tell: z.boolean(),
    // The run ended first and the agent was already told.
    told: z.boolean(),
    error: z.string().nullable(),
  }),
});

export type AgentRunTellRun = NonNullable<z.infer<typeof AgentRunTellSetRequestSchema>["run"]>;

/** How a command ended, for the notice in the chat. Rides on its `plain_text` detail. */
export const CommandEndSchema = z.object({
  /** "ended", "failed", "stopped", "lost" or "unstarted". Open, so a later one breaks no older app. */
  outcome: z.string(),
  exitCode: z.number().optional(),
  durationSeconds: z.number().optional(),
  /** `C6 failed with exit code 3 after 6s.` */
  summary: z.string(),
  command: z.string().optional(),
  /** The last lines it printed. */
  output: z.string().optional(),
});

export type CommandEnd = z.infer<typeof CommandEndSchema>;

/** Answers when the run ends, however long that takes. Stops with the connection. */
export const TerminalRunWaitEndRequestSchema = z.object({
  type: z.literal("terminal.run.wait_end.request"),
  requestId: z.string(),
  terminalId: z.string(),
  runId: z.string(),
});

export const TerminalRunWaitEndResponseSchema = z.object({
  type: z.literal("terminal.run.wait_end.response"),
  payload: z.object({
    requestId: z.string(),
    end: z
      .object({
        // "exited", "closed" (someone closed the terminal), "unstarted" (the command never reached
        // it) or "lost". Open, so a later state does not break an older daemon, which reads
        // anything it does not know as "lost".
        outcome: z.string(),
        exitCode: z.number().nullable(),
        durationSeconds: z.number().nullable(),
        /** The end of the output, already trimmed. */
        lines: z.array(z.string()),
        /** Someone pressed Ctrl-C right before it ended. */
        interrupted: z.boolean().optional(),
        /** Which command that terminal was started for (`commandHash`). */
        commandHash: z.string().optional(),
      })
      .nullable(),
    error: z.string().nullable(),
  }),
});

export type TerminalRunEndPayload = NonNullable<
  z.infer<typeof TerminalRunWaitEndResponseSchema>["payload"]["end"]
>;
