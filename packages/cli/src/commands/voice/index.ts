import { Command } from "commander";
import {
  VoiceTraceReadError,
  readVoiceTrace,
  resolveVoiceTraceDir,
  summarizeVoiceTurns,
  type VoiceTraceRecord,
  type VoiceTraceTurn,
} from "@getpaseo/server/voice-trace";
import { addJsonOption, addLocalDaemonOptions } from "../../utils/command-options.js";
import { connectToDaemon } from "../../utils/client.js";
import { runVoiceRecoverCommand, type VoiceRecoverOptions } from "./recover.js";
import { parseDuration } from "../../utils/duration.js";
import {
  withOutput,
  type CommandError,
  type CommandOptions,
  type ListResult,
  type OutputSchema,
} from "../../output/index.js";

// Reads the voice trace the local daemon writes (`voice-trace.ts` in the server). Local files
// only: no daemon connection, so it works while the daemon is down.

const DEFAULT_SINCE = "24h";

interface VoiceTraceOptions extends CommandOptions {
  since?: string;
}

export interface VoiceTraceEventRow {
  at: string;
  turn: string;
  event: string;
  details: string;
}

function clock(iso: string): string {
  const at = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

function seconds(ms: number | null): string {
  return ms === null ? "-" : `${(ms / 1000).toFixed(1)}s`;
}

export function parseSince(raw: string | undefined, now: number = Date.now()): Date {
  const value = raw ?? DEFAULT_SINCE;
  if (/^(?:\d+[smhd])+$/.test(value.trim())) return new Date(now - parseDuration(value));
  const at = Date.parse(value);
  if (Number.isNaN(at)) {
    throw {
      code: "INVALID_TIMESTAMP",
      message: `Invalid --since value: ${value}`,
      details: "Use a duration such as 30m or 2h, or a time such as 2026-12-10T14:00:00.",
    } satisfies CommandError;
  }
  return new Date(at);
}

async function readTrace(agentId: string, options: VoiceTraceOptions) {
  try {
    return await readVoiceTrace({
      dir: resolveVoiceTraceDir(),
      agentId,
      since: parseSince(options.since),
    });
  } catch (error) {
    if (error instanceof VoiceTraceReadError) {
      throw { code: error.code, message: error.message } satisfies CommandError;
    }
    throw error;
  }
}

export const voiceTraceTurnSchema: OutputSchema<VoiceTraceTurn> = {
  idField: "turn",
  columns: [
    { header: "TIME", field: (turn) => clock(turn.at) },
    { header: "TURN", field: "turn" },
    { header: "SPEECH", field: (turn) => seconds(turn.speechMs), align: "right" },
    { header: "PAUSE", field: (turn) => seconds(turn.pauseMs), align: "right" },
    { header: "STT WAIT", field: (turn) => seconds(turn.sttWaitMs), align: "right" },
    { header: "BEEP", field: "beep" },
    { header: "OUTCOME", field: "outcome" },
    { header: "TEXT", field: (turn) => turn.text ?? "-" },
  ],
};

const voiceTraceEventSchema: OutputSchema<VoiceTraceEventRow> = {
  idField: "event",
  columns: [
    { header: "TIME", field: (row) => clock(row.at) },
    { header: "TURN", field: "turn" },
    { header: "EVENT", field: "event" },
    { header: "DETAILS", field: "details" },
  ],
};

export async function runVoiceTraceCommand(
  agentId: string,
  options: VoiceTraceOptions,
): Promise<ListResult<VoiceTraceTurn>> {
  const { records } = await readTrace(agentId, options);
  return { type: "list", data: summarizeVoiceTurns(records), schema: voiceTraceTurnSchema };
}

export function toEventRow(record: VoiceTraceRecord): VoiceTraceEventRow {
  const { at, agentId: _agentId, turn, event, ...fields } = record;
  return { at, turn: turn ?? "-", event, details: JSON.stringify(fields) };
}

async function runVoiceEventsCommand(
  agentId: string,
  options: VoiceTraceOptions,
): Promise<ListResult<VoiceTraceEventRow>> {
  const { records } = await readTrace(agentId, options);
  return { type: "list", data: records.map(toEventRow), schema: voiceTraceEventSchema };
}

function addTraceOptions(command: Command): Command {
  return addJsonOption(command).option(
    "--since <time>",
    `Start from a duration ago (30m, 2h, 1d) or a time (default: ${DEFAULT_SINCE})`,
  );
}

export function createVoiceCommand(): Command {
  const voice = new Command("voice").description("Voice mode commands");
  addTraceOptions(
    voice
      .command("trace")
      .description("Show each voice turn: what was heard, the beep, and where the words went")
      .argument("<agentId>", "Agent id or its start"),
  ).action(
    withOutput((agentId: string, options: VoiceTraceOptions, _command: Command) =>
      runVoiceTraceCommand(agentId, options),
    ),
  );
  addTraceOptions(
    voice
      .command("events")
      .description("Show every voice trace event, in order")
      .argument("<agentId>", "Agent id or its start"),
  ).action(
    withOutput((agentId: string, options: VoiceTraceOptions, _command: Command) =>
      runVoiceEventsCommand(agentId, options),
    ),
  );
  addLocalDaemonOptions(
    addTraceOptions(
      voice
        .command("recover")
        .description(
          "Turn a lost voice turn or dictation back into text from its kept audio (newest by default)",
        )
        .argument("<agentId>", "Agent id or its start")
        .option("--turn <id>", "The lost turn's id or its start (see `paseo voice trace`)")
        .option("--send", "Send the text to the agent as a message"),
    ),
  ).action(
    withOutput(async (agentId: string, options: VoiceRecoverOptions, _command: Command) => {
      const { agentId: resolvedAgentId, records } = await readTrace(agentId, options);
      return runVoiceRecoverCommand(
        { dir: resolveVoiceTraceDir(), agentId: resolvedAgentId, records, options },
        () => connectToDaemon({ target: options.daemonTarget }),
      );
    }),
  );
  return voice;
}
