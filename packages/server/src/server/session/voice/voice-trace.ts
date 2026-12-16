import { appendFile, mkdir, open, readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type pino from "pino";

// The voice trace: one JSON line per voice event, per agent and day, so a lost or split message
// can be traced after the fact (`paseo voice trace <agentId>`). Each turn's audio (what
// speech-to-text heard) is saved next to it as a WAV unless `features.voiceMode.traceAudio` is
// `false`. Nothing here leaves the machine.
//
//   <dir>/<YYYY-MM-DD>/<agentId>.jsonl
//   <dir>/<YYYY-MM-DD>/<agentId>-audio/<HHMMSS-mmm>-<turn>.wav
//
// Days are local time. Folders older than 14 days are deleted, and past 5 GB of audio the oldest
// clips go first.

export const VOICE_TRACE_KEEP_DAYS = 14;
export const VOICE_TRACE_AUDIO_CAP_BYTES = 5 * 1024 ** 3;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_FOLDER = /^\d{4}-\d{2}-\d{2}$/;
const WAV_HEADER_BYTES = 44;

/** `PASEO_VOICE_TRACE_DIR`, else `$XDG_STATE_HOME/paseo/voice-trace`, else `~/.local/state/...`. */
export function resolveVoiceTraceDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.PASEO_VOICE_TRACE_DIR?.trim();
  if (explicit) return resolve(explicit);
  const stateHome = env.XDG_STATE_HOME?.trim() || join(homedir(), ".local", "state");
  return join(stateHome, "paseo", "voice-trace");
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** The local-time day folder name of a moment. */
export function voiceTraceDay(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** Agent ids are UUIDs; anything else is made safe for a file name. */
export function voiceTraceFileStem(agentId: string): string {
  return agentId.replace(/[^A-Za-z0-9._-]/g, "_");
}

export interface VoiceTraceRecord {
  /** ISO time of the event. */
  at: string;
  agentId: string;
  /** The voice turn the event belongs to (first 8 characters of its id). */
  turn?: string;
  event: string;
  [field: string]: unknown;
}

export interface VoiceTraceAudio {
  agentId: string;
  turn: string;
  at: Date;
  /** 16-bit mono PCM, in order. */
  pcm16: Buffer[];
  sampleRate: number;
}

export interface VoiceTraceStore {
  append(record: VoiceTraceRecord): void;
  /** Whether turn audio is kept now (`features.voiceMode.traceAudio`). */
  audioEnabled(): boolean;
  /** Saves a turn's audio; returns its path inside the trace folder, or null when audio is off. */
  saveTurnAudio(audio: VoiceTraceAudio): string | null;
}

function wavHeader(dataBytes: number, sampleRate: number): Buffer {
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

/**
 * Writes the trace to disk. One per daemon: every voice session appends through it, and writes
 * go out one after another, so lines from two sessions never interleave mid-line.
 */
export class FileVoiceTraceStore implements VoiceTraceStore {
  private readonly dir: string;
  private readonly isAudioEnabled: () => boolean;
  private readonly logger: pino.Logger;
  private readonly now: () => number;
  private readonly keepDays: number;
  private readonly audioCapBytes: number;
  private chain: Promise<void> = Promise.resolve();
  private readonly madeDirs = new Set<string>();
  private lastPruneAt: number | null = null;
  private audioBytes = 0;

  constructor(options: {
    dir: string;
    /** Read at every turn, so the setting applies at once. */
    audioEnabled: () => boolean;
    logger: pino.Logger;
    now?: () => number;
    keepDays?: number;
    audioCapBytes?: number;
  }) {
    this.dir = options.dir;
    this.isAudioEnabled = options.audioEnabled;
    this.logger = options.logger;
    this.now = options.now ?? Date.now;
    this.keepDays = options.keepDays ?? VOICE_TRACE_KEEP_DAYS;
    this.audioCapBytes = options.audioCapBytes ?? VOICE_TRACE_AUDIO_CAP_BYTES;
  }

  append(record: VoiceTraceRecord): void {
    const dayDir = join(this.dir, voiceTraceDay(new Date(record.at)));
    const file = join(dayDir, `${voiceTraceFileStem(record.agentId)}.jsonl`);
    const line = `${JSON.stringify(record)}\n`;
    this.enqueue(async () => {
      await this.ensureDir(dayDir);
      await appendFile(file, line);
    });
    this.maybePrune();
  }

  audioEnabled(): boolean {
    return this.isAudioEnabled();
  }

  saveTurnAudio(audio: VoiceTraceAudio): string | null {
    if (!this.isAudioEnabled()) return null;
    const { at } = audio;
    const folder = join(voiceTraceDay(at), `${voiceTraceFileStem(audio.agentId)}-audio`);
    const name = `${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}-${pad(at.getMilliseconds(), 3)}-${voiceTraceFileStem(audio.turn)}.wav`;
    const relativePath = join(folder, name);
    const dataBytes = audio.pcm16.reduce((total, chunk) => total + chunk.length, 0);
    this.enqueue(async () => {
      await this.ensureDir(join(this.dir, folder));
      const handle = await open(join(this.dir, relativePath), "w");
      try {
        await handle.writev([wavHeader(dataBytes, audio.sampleRate), ...audio.pcm16]);
      } finally {
        await handle.close();
      }
      this.audioBytes += WAV_HEADER_BYTES + dataBytes;
      if (this.audioBytes > this.audioCapBytes) await this.prune();
    });
    return relativePath;
  }

  /** Resolves once every write queued so far is on disk. */
  flush(): Promise<void> {
    return this.chain;
  }

  /** Deletes day folders past the keep window, then the oldest clips while audio is over the cap. */
  async prune(): Promise<void> {
    const oldestKept = voiceTraceDay(new Date(this.now() - (this.keepDays - 1) * DAY_MS));
    const days = (await listDir(this.dir)).filter((name) => DAY_FOLDER.test(name));
    const kept: string[] = [];
    for (const day of days) {
      if (day < oldestKept) await rm(join(this.dir, day), { recursive: true, force: true });
      else kept.push(day);
    }

    const clips: Array<{ path: string; bytes: number; mtimeMs: number }> = [];
    for (const day of kept) {
      for (const folder of await listDir(join(this.dir, day))) {
        if (!folder.endsWith("-audio")) continue;
        const folderPath = join(this.dir, day, folder);
        for (const name of await listDir(folderPath)) {
          if (!name.endsWith(".wav")) continue;
          const path = join(folderPath, name);
          const info = await stat(path).catch(() => null);
          if (info) clips.push({ path, bytes: info.size, mtimeMs: info.mtimeMs });
        }
      }
    }
    let total = clips.reduce((sum, clip) => sum + clip.bytes, 0);
    clips.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const clip of clips) {
      if (total <= this.audioCapBytes) break;
      await rm(clip.path, { force: true });
      total -= clip.bytes;
    }
    this.audioBytes = total;
    this.madeDirs.clear();
  }

  private maybePrune(): void {
    const now = this.now();
    if (this.lastPruneAt !== null && now - this.lastPruneAt < PRUNE_EVERY_MS) return;
    this.lastPruneAt = now;
    this.enqueue(() => this.prune());
  }

  private async ensureDir(dir: string): Promise<void> {
    if (this.madeDirs.has(dir)) return;
    await mkdir(dir, { recursive: true });
    this.madeDirs.add(dir);
  }

  private enqueue(work: () => Promise<void>): void {
    this.chain = this.chain.then(work).catch((error) => {
      this.logger.warn({ err: error, dir: this.dir }, "Voice trace write failed");
    });
  }
}

/** The short turn id used in the trace and the clip names. */
export function shortTurnId(turnId: string): string {
  return turnId.slice(0, 8);
}

/** Why a playback ended, from its abort signal. */
export function playbackStopReason(signal: AbortSignal): string {
  if (!signal.aborted) return "played";
  return typeof signal.reason === "string" ? signal.reason : "aborted";
}

function toDbfs(value: number): number {
  if (value <= 0) return -120;
  return Math.round(20 * Math.log10(value / 32768) * 10) / 10;
}

export interface MicLevel {
  /** Loudest sample in the window, dBFS. Speech near the mouth peaks around -20 to -6. */
  peakDb: number;
  /** Average level in the window, dBFS. Room quiet sits near -60; a dead mic near -120. */
  rmsDb: number;
  /** Audio in the window, in ms, at `sampleRate`. Under 1000 means chunks were lost or late. */
  audioMs: number;
}

/**
 * Mic level once a second, for the trace: a dead or muffled mic (a Bluetooth headset that fell
 * back to its call profile, a covered phone) shows as low levels next to a turn that got no text.
 */
export class MicLevelMeter {
  private windowStartedAt: number | null = null;
  private peak = 0;
  private sumSquares = 0;
  private samples = 0;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(options: { windowMs?: number; now?: () => number } = {}) {
    this.windowMs = options.windowMs ?? 1000;
    this.now = options.now ?? Date.now;
  }

  /** Adds 16-bit mono PCM; returns the level of a finished window, then starts the next. */
  add(pcm16: Buffer, sampleRate: number): MicLevel | null {
    const now = this.now();
    this.windowStartedAt ??= now;
    for (let offset = 0; offset + 1 < pcm16.length; offset += 2) {
      const sample = pcm16.readInt16LE(offset);
      const magnitude = Math.abs(sample);
      if (magnitude > this.peak) this.peak = magnitude;
      this.sumSquares += sample * sample;
    }
    this.samples += Math.floor(pcm16.length / 2);
    if (now - this.windowStartedAt < this.windowMs) return null;
    const level = {
      peakDb: toDbfs(this.peak),
      rmsDb: toDbfs(this.samples > 0 ? Math.sqrt(this.sumSquares / this.samples) : 0),
      audioMs: Math.round((this.samples / sampleRate) * 1000),
    };
    this.reset();
    this.windowStartedAt = now;
    return level;
  }

  reset(): void {
    this.windowStartedAt = null;
    this.peak = 0;
    this.sumSquares = 0;
    this.samples = 0;
  }
}

/**
 * One voice session's view of the trace: stamps the time, the agent voice is on and the current
 * turn. Without a store (tests, dictation-only sessions) it records nothing.
 */
export class VoiceTrace {
  /** The turn whose transcript is being routed; events with no turn of their own join it. */
  turn: string | null = null;
  private readonly store: VoiceTraceStore | undefined;
  private readonly agentId: () => string | null;

  constructor(store: VoiceTraceStore | undefined, agentId: () => string | null) {
    this.store = store;
    this.agentId = agentId;
  }

  /** Whether the next turn's audio should be kept (a store that keeps audio, and an agent). */
  get wantsAudio(): boolean {
    return this.store !== undefined && this.agentId() !== null && this.store.audioEnabled();
  }

  event(
    event: string,
    fields: Record<string, unknown> = {},
    options: { turn?: string | null; agentId?: string } = {},
  ): void {
    const agentId = options.agentId ?? this.agentId();
    if (!this.store || !agentId) return;
    const turn = options.turn === undefined ? this.turn : options.turn;
    this.store.append({
      at: new Date().toISOString(),
      agentId,
      ...(turn ? { turn } : {}),
      event,
      ...fields,
    });
  }

  /** Saves the turn's audio when the store keeps audio; returns the clip path or null. */
  saveTurnAudio(turn: string, pcm16: Buffer[], sampleRate: number): string | null {
    const agentId = this.agentId();
    if (!this.store || !agentId || pcm16.length === 0) return null;
    return this.store.saveTurnAudio({ agentId, turn, at: new Date(), pcm16, sampleRate });
  }
}
