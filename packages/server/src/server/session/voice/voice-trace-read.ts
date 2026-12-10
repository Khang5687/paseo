import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { voiceTraceDay, type VoiceTraceRecord } from "./voice-trace.js";

// Reads the voice trace back for `paseo voice trace`. Kept apart from the writer so the CLI loads
// no daemon code.

export { resolveVoiceTraceDir } from "./voice-trace.js";
export type { VoiceTraceRecord } from "./voice-trace.js";

export interface VoiceTraceTurn {
  turn: string;
  /** ISO time of the turn's first event (its speech start when that was traced). */
  at: string;
  speechMs: number | null;
  /** Quiet before the speech started, since the previous speech stopped. */
  pauseMs: number | null;
  /** From the end of speech to the final transcript. */
  sttWaitMs: number | null;
  text: string | null;
  /** "played", "sent, no ack" or "-". */
  beep: string;
  /** What happened to the words, in order ("joined held → beep+hold → send: hold ended → sent"). */
  outcome: string;
  /** Clip path inside the trace folder. */
  audio: string | null;
}

export class VoiceTraceReadError extends Error {
  constructor(
    readonly code: "NO_TRACE" | "AMBIGUOUS_AGENT",
    message: string,
  ) {
    super(message);
  }
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

/**
 * Every record for one agent since `since`. `agentId` may be a prefix; it must name one agent.
 * Lines that do not parse are skipped (a line cut short by a crash).
 */
export async function readVoiceTrace(input: {
  dir: string;
  agentId: string;
  since: Date;
}): Promise<{ agentId: string; records: VoiceTraceRecord[] }> {
  const firstDay = voiceTraceDay(input.since);
  const days = (await listDir(input.dir)).filter((day) => day >= firstDay).sort();
  const filesByAgent = new Map<string, string[]>();
  for (const day of days) {
    for (const name of await listDir(join(input.dir, day))) {
      if (!name.endsWith(".jsonl") || !name.startsWith(input.agentId)) continue;
      const agentId = name.slice(0, -".jsonl".length);
      const files = filesByAgent.get(agentId) ?? [];
      files.push(join(input.dir, day, name));
      filesByAgent.set(agentId, files);
    }
  }
  if (filesByAgent.size === 0) {
    throw new VoiceTraceReadError(
      "NO_TRACE",
      `No voice trace for ${input.agentId} since ${input.since.toISOString()} in ${input.dir}`,
    );
  }
  if (filesByAgent.size > 1) {
    throw new VoiceTraceReadError(
      "AMBIGUOUS_AGENT",
      `${input.agentId} matches several agents: ${[...filesByAgent.keys()].join(", ")}`,
    );
  }
  const [[agentId, files]] = [...filesByAgent.entries()];
  const sinceMs = input.since.getTime();
  const records: VoiceTraceRecord[] = [];
  for (const file of files) {
    for (const line of (await readFile(file, "utf8")).split("\n")) {
      if (!line) continue;
      try {
        const record = JSON.parse(line) as VoiceTraceRecord;
        if (Date.parse(record.at) >= sinceMs) records.push(record);
      } catch {
        // A line cut short by a crash.
      }
    }
  }
  records.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { agentId, records };
}

function numberField(record: VoiceTraceRecord, field: string): number | null {
  const value = record[field];
  return typeof value === "number" ? value : null;
}

function stringField(record: VoiceTraceRecord, field: string): string | null {
  const value = record[field];
  return typeof value === "string" ? value : null;
}

/** The short label a turn event adds to the turn's outcome, or null for events that add none. */
function outcomeStep(record: VoiceTraceRecord): string | null {
  switch (record.event) {
    case "stt.final":
      return record.outcome === "timeout" ? "stt timeout" : null;
    case "turn.dropped":
      return `dropped: ${stringField(record, "reason") ?? "?"}`;
    case "turn.route":
      return stringField(record, "to");
    case "stop_word":
      return `stop word "${stringField(record, "phrase") ?? "?"}"`;
    case "gate.join":
      return "joined held";
    case "gate.hold":
      return "beep+hold";
    case "gate.word_hold":
      return "word hold";
    case "gate.waiting_over":
      return "waits for over";
    case "gate.cancel":
      return "cancelled";
    case "gate.discard":
      return "discarded";
    case "gate.send":
      return `send: ${stringField(record, "why") ?? "?"}`;
    case "agent.send":
      return "sent";
    default:
      return null;
  }
}

/** One row per turn, in the order the turns were spoken. */
export function summarizeVoiceTurns(records: VoiceTraceRecord[]): VoiceTraceTurn[] {
  const turns = new Map<string, VoiceTraceTurn>();
  const stepsByTurn = new Map<string, string[]>();
  for (const record of records) {
    if (!record.turn) continue;
    let turn = turns.get(record.turn);
    let steps = stepsByTurn.get(record.turn);
    if (!turn || !steps) {
      turn = {
        turn: record.turn,
        at: record.at,
        speechMs: null,
        pauseMs: null,
        sttWaitMs: null,
        text: null,
        beep: "-",
        outcome: "",
        audio: null,
      };
      steps = [];
      turns.set(record.turn, turn);
      stepsByTurn.set(record.turn, steps);
    }
    if (record.event === "vad.speech_start") {
      turn.at = record.at;
      turn.pauseMs = numberField(record, "pauseMs");
    } else if (record.event === "vad.speech_stop") {
      turn.speechMs = numberField(record, "speechMs");
    } else if (record.event === "stt.final") {
      turn.text = stringField(record, "text");
      turn.sttWaitMs = numberField(record, "waitMs");
      turn.audio = stringField(record, "audio");
    } else if (record.event === "beep.sent") {
      if (turn.beep === "-") turn.beep = "sent, no ack";
    } else if (record.event === "beep.played") {
      turn.beep = "played";
    }
    const step = outcomeStep(record);
    if (step && steps.at(-1) !== step) steps.push(step);
  }
  for (const [id, turn] of turns) {
    const steps = stepsByTurn.get(id) ?? [];
    turn.outcome = steps.length > 0 ? steps.join(" → ") : "no outcome traced";
  }
  return [...turns.values()];
}
