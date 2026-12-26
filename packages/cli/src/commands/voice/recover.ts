import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { findLostTurns, type VoiceLostTurn } from "@getpaseo/server/voice-trace";
import { connectToDaemon } from "../../utils/client.js";
import type {
  CommandError,
  CommandOptions,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";

// Turns a lost voice turn or dictation back into text: reads its clip from the local voice trace
// and runs it through the daemon's dictation again.

/** One second of audio per chunk: the daemon commits in 15 s segments, so the size only sets the message count. */
const CHUNK_SECONDS = 1;
/** The trace file for dictation in a draft box: it names no agent to send to. */
const DICTATION_TRACE_STEM = "dictation";

export interface VoiceRecoverOptions extends CommandOptions {
  since?: string;
  turn?: string;
  send?: boolean;
}

export interface VoiceRecoverResult {
  turn: string;
  lostAt: string;
  reason: string;
  text: string;
  sent: boolean;
}

export const voiceRecoverSchema: OutputSchema<VoiceRecoverResult> = {
  idField: "turn",
  columns: [
    { header: "TURN", field: "turn" },
    { header: "REASON", field: "reason" },
    { header: "SENT", field: (row) => (row.sent ? "yes" : "no") },
    { header: "TEXT", field: "text" },
  ],
};

type RecoverClient = Pick<
  Awaited<ReturnType<typeof connectToDaemon>>,
  | "startDictationStream"
  | "sendDictationStreamChunk"
  | "finishDictationStream"
  | "sendAgentMessage"
  | "close"
>;

/** The 16-bit mono samples and rate of a trace clip. */
export function readWavPcm16(wav: Buffer): { sampleRate: number; pcm16: Buffer } {
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Not a WAV file");
  }
  let sampleRate: number | null = null;
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") sampleRate = wav.readUInt32LE(body + 4);
    if (id === "data") {
      if (sampleRate === null) throw new Error("WAV has no fmt chunk before its data");
      return { sampleRate, pcm16: wav.subarray(body, Math.min(wav.length, body + size)) };
    }
    offset = body + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

/** The lost turn `turn` names (its start), or the newest one. */
export function pickLostTurn(lost: VoiceLostTurn[], turn: string | undefined): VoiceLostTurn {
  const matches = turn ? lost.filter((entry) => entry.turn?.startsWith(turn)) : lost;
  const picked = matches.at(-1);
  if (!picked) {
    throw {
      code: "NO_LOST_TURN",
      message: turn
        ? `No lost turn ${turn} with kept audio in this time range`
        : "No lost turn with kept audio in this time range",
      details: "Widen --since, or check `paseo voice trace` for the turn id.",
    } satisfies CommandError;
  }
  return picked;
}

// A clip that fails again (silence, no words) is a plain CLI error, not a stack trace.
async function finishRecovery(
  client: RecoverClient,
  dictationId: string,
  finalSeq: number,
  clip: string,
): Promise<string> {
  try {
    return (await client.finishDictationStream(dictationId, finalSeq)).text;
  } catch (error) {
    throw {
      code: "RECOVER_FAILED",
      message: `Speech-to-text failed on the kept clip: ${error instanceof Error ? error.message : String(error)}`,
      details: `Play the clip to hear what it holds: ${clip}`,
    } satisfies CommandError;
  }
}

export async function runVoiceRecoverCommand(
  input: {
    dir: string;
    agentId: string;
    records: Parameters<typeof findLostTurns>[0];
    options: VoiceRecoverOptions;
  },
  connect: () => Promise<RecoverClient>,
): Promise<SingleResult<VoiceRecoverResult>> {
  const lost = pickLostTurn(findLostTurns(input.records), input.options.turn);
  if (input.options.send && input.agentId === DICTATION_TRACE_STEM) {
    throw {
      code: "NO_AGENT",
      message: "This dictation was in a box with no agent yet, so --send has nowhere to go",
      details: "Run without --send and paste the text.",
    } satisfies CommandError;
  }
  const { sampleRate, pcm16 } = readWavPcm16(await readFile(join(input.dir, lost.audio)));
  const format = `audio/pcm;rate=${sampleRate};bits=16`;
  const chunkBytes = sampleRate * 2 * CHUNK_SECONDS;
  const dictationId = randomUUID();

  const client = await connect();
  try {
    await client.startDictationStream(dictationId, format);
    let seq = 0;
    for (let offset = 0; offset < pcm16.length; offset += chunkBytes) {
      const chunk = pcm16.subarray(offset, offset + chunkBytes);
      client.sendDictationStreamChunk(dictationId, seq, chunk.toString("base64"), format);
      seq += 1;
    }
    const text = await finishRecovery(client, dictationId, seq - 1, join(input.dir, lost.audio));
    if (input.options.send && text) await client.sendAgentMessage(input.agentId, text);
    return {
      type: "single",
      data: {
        turn: lost.turn ?? "-",
        lostAt: lost.at,
        reason: lost.reason,
        text,
        sent: Boolean(input.options.send && text),
      },
      schema: voiceRecoverSchema,
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}
