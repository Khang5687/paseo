import { EventEmitter } from "node:events";
import type pino from "pino";
import { v4 as uuidv4 } from "uuid";
import { WebSocket } from "ws";

import type {
  SpeechToTextProvider,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech-provider.js";
import type { ElevenLabsSttConfig } from "./stt-config.js";

// Scribe's realtime API takes 16 kHz PCM16 (`pcm_16000`, its recommended format), the rate the
// voice turn detector already runs at, so voice audio needs no second resample.
const SAMPLE_RATE = 16_000;
/**
 * How long Scribe may stay silent: from opening a segment's socket to `session_started`, and from
 * the closing commit to its `committed_transcript`. Past it the segment fails, and with the local
 * fallback behind it the local model hears that turn.
 */
export const ELEVENLABS_STT_RESPONSE_TIMEOUT_MS = 3000;
/**
 * Scribe commits by itself after about 36 s of audio, and its docs advise committing every
 * 20-30 s for latency. Committing at 25 s keeps every commit ours, so each closing commit is
 * answered by exactly one `committed_transcript`.
 */
const INTERNAL_COMMIT_BYTES = 25 * SAMPLE_RATE * 2;

/** Messages that are not errors; every other message with an `error` field is one. */
const INFO_MESSAGE_TYPES: Record<string, true> = {
  session_started: true,
  partial_transcript: true,
  committed_transcript: true,
  committed_transcript_with_timestamps: true,
  warning: true,
  keyterms_updated: true,
  keyterms_update_rejected: true,
};

export class ElevenLabsSttError extends Error {
  constructor(
    message: string,
    /** Short and safe to log: Scribe's error type, an HTTP status, or what timed out. */
    readonly reason: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ElevenLabsSttError";
  }
}

export interface ElevenLabsRealtimeSttOptions {
  responseTimeoutMs?: number;
}

/** The realtime URL for one segment. The key goes in a header, never in the URL. */
export function buildScribeRealtimeUrl(config: ElevenLabsSttConfig): string {
  const url = new URL("/v1/speech-to-text/realtime", config.baseUrl);
  url.searchParams.set("model_id", config.model);
  url.searchParams.set("audio_format", `pcm_${SAMPLE_RATE}`);
  url.searchParams.set("commit_strategy", "manual");
  for (const term of config.keyterms) url.searchParams.append("keyterms", term);
  if (config.language) url.searchParams.set("language_code", config.language);
  // Only Scribe v3 Live has it (other models refuse the connection). Without a set language it
  // follows switches mid-sentence, such as Vietnamese words inside English.
  else if (config.model === "scribe_v3_live") url.searchParams.set("multilang_mode", "true");
  return url.toString();
}

interface ScribeSegmentEvents {
  onPartial(text: string): void;
  onFinal(text: string): void;
  onError(error: ElevenLabsSttError): void;
}

/**
 * One segment (the audio between two commits of the session) on its own socket. Scribe closes a
 * socket that gets no audio for 15 s, and voice sends audio only while the owner talks, so a
 * socket per segment is opened at its first audio and closed once its text is final.
 */
class ScribeSegment {
  private readonly socket: WebSocket;
  private started = false;
  private readonly waiting: string[] = [];
  private readonly committedTexts: string[] = [];
  private partial = "";
  private pendingCommits = 0;
  private bytesSinceCommit = 0;
  private closingCommitSent = false;
  private finished = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly id: string,
    config: ElevenLabsSttConfig,
    private readonly responseTimeoutMs: number,
    private readonly events: ScribeSegmentEvents,
  ) {
    this.socket = new WebSocket(buildScribeRealtimeUrl(config), {
      headers: { "xi-api-key": config.apiKey },
    });
    this.armTimer("no session_started");
    this.socket.on("message", (data) => this.handleMessage(data.toString()));
    this.socket.on("error", (error) => {
      // `Unexpected server response: 401` when the key or quota is refused at the upgrade.
      const status = /Unexpected server response: (\d+)/.exec(error.message)?.[1];
      this.fail(
        new ElevenLabsSttError(`Scribe connection failed: ${error.message}`, status ?? "network", {
          cause: error,
        }),
      );
    });
    this.socket.on("close", (code) => {
      this.fail(new ElevenLabsSttError(`Scribe closed the connection (${code})`, `closed ${code}`));
    });
  }

  appendPcm16(pcm16: Buffer): void {
    if (this.finished) return;
    this.bytesSinceCommit += pcm16.length;
    const commit = this.bytesSinceCommit >= INTERNAL_COMMIT_BYTES;
    if (commit) {
      this.bytesSinceCommit = 0;
      this.pendingCommits += 1;
    }
    this.send({
      message_type: "input_audio_chunk",
      audio_base_64: pcm16.toString("base64"),
      commit,
      sample_rate: SAMPLE_RATE,
    });
  }

  /** The closing commit: the segment's text is final once every commit is answered. */
  commit(): void {
    if (this.finished || this.closingCommitSent) return;
    this.closingCommitSent = true;
    if (this.bytesSinceCommit > 0) {
      this.bytesSinceCommit = 0;
      this.pendingCommits += 1;
      this.send({
        message_type: "input_audio_chunk",
        audio_base_64: "",
        commit: true,
        sample_rate: SAMPLE_RATE,
      });
    }
    if (this.pendingCommits === 0) {
      this.finish();
      return;
    }
    this.armTimer("no committed_transcript");
  }

  close(): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    this.socket.terminate();
  }

  private send(message: Record<string, unknown>): void {
    const json = JSON.stringify(message);
    if (this.started) this.socket.send(json);
    else this.waiting.push(json);
  }

  private armTimer(what: string): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.fail(
        new ElevenLabsSttError(
          `Scribe gave ${what} within ${this.responseTimeoutMs} ms`,
          `timeout: ${what}`,
        ),
      );
    }, this.responseTimeoutMs);
  }

  private handleMessage(raw: string): void {
    if (this.finished) return;
    let message: { message_type?: unknown; text?: unknown; error?: unknown };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const type = typeof message.message_type === "string" ? message.message_type : "";
    const text = typeof message.text === "string" ? message.text.trim() : "";
    if (!INFO_MESSAGE_TYPES[type] && typeof message.error === "string") {
      this.fail(new ElevenLabsSttError(`Scribe ${type}: ${message.error}`, type || "error"));
      return;
    }
    switch (type) {
      case "session_started":
        this.started = true;
        clearTimeout(this.timer);
        for (const json of this.waiting.splice(0)) this.socket.send(json);
        if (this.closingCommitSent) this.armTimer("no committed_transcript");
        return;
      case "partial_transcript":
        // An empty partial is a keepalive or the start of a segment: nothing new to show.
        if (!text || text === this.partial) return;
        this.partial = text;
        this.events.onPartial(this.joined());
        return;
      case "committed_transcript":
        this.pendingCommits = Math.max(0, this.pendingCommits - 1);
        this.partial = "";
        if (text) this.committedTexts.push(text);
        if (this.closingCommitSent && this.pendingCommits === 0) {
          this.finish();
          return;
        }
        if (text) this.events.onPartial(this.joined());
        return;
    }
  }

  private joined(): string {
    return [...this.committedTexts, this.partial].filter(Boolean).join(" ");
  }

  private finish(): void {
    this.finished = true;
    clearTimeout(this.timer);
    this.socket.close(1000);
    this.events.onFinal(this.committedTexts.join(" "));
  }

  private fail(error: ElevenLabsSttError): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    this.socket.terminate();
    this.events.onError(error);
  }
}

class ElevenLabsRealtimeSttSession extends EventEmitter implements StreamingTranscriptionSession {
  readonly requiredSampleRate = SAMPLE_RATE;
  private connected = false;
  private segmentId = uuidv4();
  private previousSegmentId: string | null = null;
  private current: ScribeSegment | null = null;
  private readonly open = new Set<ScribeSegment>();

  constructor(
    private readonly config: ElevenLabsSttConfig,
    private readonly logger: pino.Logger,
    private readonly responseTimeoutMs: number,
  ) {
    super();
  }

  // Sockets open per segment, at its first audio.
  async connect(): Promise<void> {
    this.connected = true;
  }

  appendPcm16(pcm16: Buffer): void {
    if (!this.connected) {
      this.emit("error", new Error("STT session not connected"));
      return;
    }
    this.current ??= this.openSegment(this.segmentId);
    this.current.appendPcm16(pcm16);
  }

  commit(): void {
    if (!this.connected) {
      this.emit("error", new Error("STT session not connected"));
      return;
    }
    const segmentId = this.segmentId;
    const segment = this.current;
    this.emit("committed", { segmentId, previousSegmentId: this.previousSegmentId });
    this.previousSegmentId = segmentId;
    this.segmentId = uuidv4();
    this.current = null;
    if (segment) {
      segment.commit();
      return;
    }
    this.emitTranscript({ segmentId, transcript: "", isFinal: true, isLowConfidence: true });
  }

  clear(): void {
    this.current?.close();
    this.current = null;
    this.segmentId = uuidv4();
  }

  close(): void {
    this.connected = false;
    for (const segment of this.open) segment.close();
    this.open.clear();
    this.current = null;
  }

  private openSegment(id: string): ScribeSegment {
    const segment: ScribeSegment = new ScribeSegment(id, this.config, this.responseTimeoutMs, {
      onPartial: (transcript) => {
        this.emitTranscript({ segmentId: id, transcript, isFinal: false });
      },
      onFinal: (transcript) => {
        this.open.delete(segment);
        this.emitTranscript({
          segmentId: id,
          transcript,
          isFinal: true,
          ...(transcript ? {} : { isLowConfidence: true }),
        });
      },
      onError: (error) => {
        this.open.delete(segment);
        // The failed segment is gone: the next audio opens a fresh one.
        if (this.current === segment) {
          this.current = null;
          this.segmentId = uuidv4();
        }
        this.logger.warn({ reason: error.reason, segmentId: id }, error.message);
        this.emit("error", Object.assign(error, { segmentId: id }));
      },
    });
    this.open.add(segment);
    return segment;
  }

  private emitTranscript(event: StreamingTranscriptionEvent): void {
    this.emit("transcript", { ...event, provider: "elevenlabs" });
  }
}

/** ElevenLabs Scribe over its realtime WebSocket API, with live partial text. */
export class ElevenLabsRealtimeSTT implements SpeechToTextProvider {
  readonly id = "elevenlabs" as const;
  private readonly logger: pino.Logger;
  private readonly responseTimeoutMs: number;

  constructor(
    private readonly config: ElevenLabsSttConfig,
    parentLogger: pino.Logger,
    options: ElevenLabsRealtimeSttOptions = {},
  ) {
    this.logger = parentLogger.child({
      module: "speech",
      provider: "elevenlabs",
      component: "stt",
    });
    this.responseTimeoutMs = options.responseTimeoutMs ?? ELEVENLABS_STT_RESPONSE_TIMEOUT_MS;
    this.logger.info(
      { model: config.model, keyterms: config.keyterms.length, language: config.language },
      "STT (ElevenLabs Scribe realtime) initialized",
    );
  }

  createSession(params: { logger: pino.Logger }): StreamingTranscriptionSession {
    return new ElevenLabsRealtimeSttSession(
      this.config,
      params.logger.child({ provider: "elevenlabs", component: "stt-session" }),
      this.responseTimeoutMs,
    );
  }
}
