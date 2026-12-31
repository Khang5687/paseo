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

/** Events that always add the same label to the turn's outcome. */
const FIXED_OUTCOME_STEPS: Readonly<Record<string, string>> = {
  "dictation.start": "dictation",
  "dictation.cancel": "cancelled",
  "warn.no_text": "no-text warning",
  "over_voice.kept": "kept over voice",
  "over_voice.send": "sent after voice",
  "gate.join": "joined held",
  "gate.hold": "beep+hold",
  "gate.word_hold": "word hold",
  "gate.waiting_over": "waits for over",
  "gate.cancel": "cancelled",
  "gate.discard": "discarded",
  "cleanup.done": "cleaned",
  "agent.send": "sent",
};

/** Events whose label says why: the label, then the event's `reason`. */
const REASON_OUTCOME_STEPS: Readonly<Record<string, string>> = {
  "stt.fallback": "local stt",
  "stt.batch_failed": "live text kept",
  "turn.dropped": "dropped",
  "turn.lost": "lost",
  "cleanup.skipped": "not cleaned",
  "cleanup.failed": "cleanup failed",
};

/** The short label a turn event adds to the turn's outcome, or null for events that add none. */
function outcomeStep(record: VoiceTraceRecord): string | null {
  switch (record.event) {
    case "stt.final":
      return record.outcome === "timeout" ? "stt timeout" : null;
    case "turn.route":
      return stringField(record, "to");
    case "stop_word":
      return `stop word "${stringField(record, "phrase") ?? "?"}"`;
    case "gate.send":
      return `send: ${stringField(record, "why") ?? "?"}`;
    default: {
      const label = REASON_OUTCOME_STEPS[record.event];
      if (label) return `${label}: ${stringField(record, "reason") ?? "?"}`;
      return FIXED_OUTCOME_STEPS[record.event] ?? null;
    }
  }
}

/** Copies what a turn event says about the turn's timing, text, audio and beep. */
function applyTurnFields(turn: VoiceTraceTurn, record: VoiceTraceRecord): void {
  switch (record.event) {
    case "vad.speech_start":
      turn.at = record.at;
      turn.pauseMs = numberField(record, "pauseMs");
      return;
    case "vad.speech_stop":
      turn.speechMs = numberField(record, "speechMs");
      return;
    case "stt.final":
      turn.text = stringField(record, "text");
      turn.sttWaitMs = numberField(record, "waitMs");
      turn.audio = stringField(record, "audio");
      // Dictation has no VAD: its length comes with the final.
      turn.speechMs ??= numberField(record, "audioMs");
      return;
    case "turn.lost":
      turn.text ??= stringField(record, "text") || null;
      turn.audio ??= stringField(record, "audio");
      turn.speechMs ??= numberField(record, "speechMs") ?? numberField(record, "audioMs");
      return;
    case "beep.sent":
      if (turn.beep === "-") turn.beep = "sent, no ack";
      return;
    case "beep.played":
      turn.beep = "played";
      return;
    default:
      return;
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
    applyTurnFields(turn, record);
    const step = outcomeStep(record);
    if (step && steps.at(-1) !== step) steps.push(step);
  }
  for (const [id, turn] of turns) {
    const steps = stepsByTurn.get(id) ?? [];
    turn.outcome = steps.length > 0 ? steps.join(" → ") : "no outcome traced";
  }
  return [...turns.values()];
}

export interface VoiceLostTurn {
  turn: string | null;
  at: string;
  reason: string;
  /** The words heard before the turn was lost, if any. */
  text: string;
  /** Clip path inside the trace folder. */
  audio: string;
}

/** Turns and dictations that were lost with their audio kept, oldest first. */
export function findLostTurns(records: VoiceTraceRecord[]): VoiceLostTurn[] {
  const lost: VoiceLostTurn[] = [];
  for (const record of records) {
    const audio = stringField(record, "audio");
    if (record.event !== "turn.lost" || !audio) continue;
    lost.push({
      turn: record.turn ?? null,
      at: record.at,
      reason: stringField(record, "reason") ?? "?",
      text: stringField(record, "text") ?? "",
      audio,
    });
  }
  return lost;
}
