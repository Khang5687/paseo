import { EventEmitter } from "node:events";
import type pino from "pino";
import { v4 as uuidv4 } from "uuid";

import { Pcm16MonoResampler } from "../../../agent/pcm16-resampler.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech-provider.js";
import type { VoiceTerms } from "../../voice-terms.js";

// After a failure the cloud rests this long, so a dead service (no network, no credits) costs
// one fallback, not one per turn. It is tried again after the rest.
export const CLOUD_STT_RETRY_AFTER_MS = 30_000;

type SessionParams = Parameters<SpeechToTextProvider["createSession"]>[0];

export function describeSttError(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "reason" in error &&
    typeof error.reason === "string" &&
    error.reason
  ) {
    return error.reason;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Hears with the cloud speech-to-text and hands a segment (one turn in voice mode) to the local
 * model when the cloud cannot deliver it: a cloud error mid-turn, or no answer in time. Nothing
 * is lost: every segment's audio is kept until its text is final, and the local model hears all
 * of it. The final says which provider heard it and, after a fallback, why.
 */
export class CloudWithLocalFallbackStt implements SpeechToTextProvider {
  /** The cloud provider's id: the site still counts as hearing with it. */
  readonly id: string;
  private retryAt = 0;
  private failing = false;
  private lastReason = "";

  constructor(
    private readonly cloud: SpeechToTextProvider,
    private readonly local: SpeechToTextProvider,
    private readonly logger: pino.Logger,
    private readonly now: () => number = Date.now,
  ) {
    this.id = cloud.id;
  }

  get model(): string | undefined {
    return this.cloud.model;
  }

  get recordingTranscriber(): SpeechToTextProvider["recordingTranscriber"] {
    return this.cloud.recordingTranscriber;
  }

  keytermsFor(terms: VoiceTerms): string[] {
    return this.cloud.keytermsFor?.(terms) ?? [];
  }

  createSession(params: SessionParams): StreamingTranscriptionSession {
    return new FallbackSttSession(this, this.cloud.createSession(params), () =>
      this.local.createSession(params),
    );
  }

  /** Null while the cloud may be used; else why the next segment goes to the local model. */
  restingReason(): string | null {
    return this.now() >= this.retryAt ? null : `cloud resting after ${this.lastReason}`;
  }

  noteFailure(reason: string): void {
    this.retryAt = this.now() + CLOUD_STT_RETRY_AFTER_MS;
    this.lastReason = reason;
    if (this.failing) return;
    this.failing = true;
    this.logger.warn(
      { provider: this.id, reason, retryAfterMs: CLOUD_STT_RETRY_AFTER_MS },
      "Cloud speech-to-text failed; the local model hears until it recovers",
    );
  }

  noteSuccess(): void {
    if (!this.failing) return;
    this.failing = false;
    this.logger.info({ provider: this.id }, "Cloud speech-to-text is reachable again");
  }
}

/** The audio between two commits and who is hearing it. */
interface Piece {
  id: string;
  chunks: Buffer[];
  mode: "cloud" | "local";
  committed: boolean;
  done: boolean;
  fallbackReason?: string;
  local: LocalHearing | null;
}

interface LocalHearing {
  session: StreamingTranscriptionSession;
  ready: boolean;
  resampler: Pcm16MonoResampler | null;
}

class FallbackSttSession extends EventEmitter implements StreamingTranscriptionSession {
  readonly requiredSampleRate: number;
  private connected = false;
  private current: Piece = newPiece();
  private previousSegmentId: string | null = null;
  // Committed pieces waiting for their final, oldest first.
  private pending: Piece[] = [];
  // Cloud segment ids are bound to pieces at their first transcript or at commit.
  private readonly pieceByCloudId = new Map<string, Piece>();

  constructor(
    private readonly provider: CloudWithLocalFallbackStt,
    private readonly cloud: StreamingTranscriptionSession,
    private readonly createLocal: () => StreamingTranscriptionSession,
  ) {
    super();
    this.requiredSampleRate = cloud.requiredSampleRate;
    cloud.on("transcript", (event) => this.handleCloudTranscript(event));
    cloud.on("committed", ({ segmentId }) => {
      // Emitted inside `cloud.commit()`, which only cloud pieces call: the newest pending one.
      const piece = this.pending.at(-1);
      if (piece?.mode === "cloud") this.pieceByCloudId.set(segmentId, piece);
    });
    cloud.on("error", (error) => this.handleCloudError(error));
  }

  async connect(): Promise<void> {
    await this.cloud.connect();
    this.connected = true;
  }

  appendPcm16(pcm16: Buffer): void {
    if (!this.connected) {
      this.emit("error", new Error("STT session not connected"));
      return;
    }
    const piece = this.current;
    if (piece.chunks.length === 0 && piece.mode === "cloud") {
      const resting = this.provider.restingReason();
      if (resting) {
        piece.chunks.push(pcm16);
        this.hearLocally(piece, resting);
        return;
      }
    }
    piece.chunks.push(pcm16);
    if (piece.mode === "cloud") {
      this.cloud.appendPcm16(pcm16);
      return;
    }
    if (piece.local?.ready) appendLocal(piece.local, pcm16);
  }

  commit(): void {
    if (!this.connected) {
      this.emit("error", new Error("STT session not connected"));
      return;
    }
    const piece = this.current;
    this.current = newPiece();
    piece.committed = true;
    this.emit("committed", { segmentId: piece.id, previousSegmentId: this.previousSegmentId });
    this.previousSegmentId = piece.id;
    if (piece.chunks.length === 0) {
      this.finish(piece, { transcript: "", isLowConfidence: true });
      return;
    }
    this.pending.push(piece);
    if (piece.mode === "cloud") this.cloud.commit();
    else if (piece.local?.ready) piece.local.session.commit();
  }

  clear(): void {
    const piece = this.current;
    this.current = newPiece();
    piece.done = true;
    piece.local?.session.close();
    if (piece.mode === "cloud") this.cloud.clear();
  }

  close(): void {
    this.connected = false;
    this.cloud.close();
    for (const piece of [this.current, ...this.pending]) {
      piece.done = true;
      piece.local?.session.close();
    }
    this.pending = [];
    this.pieceByCloudId.clear();
  }

  private handleCloudTranscript(event: StreamingTranscriptionEvent): void {
    let piece = this.pieceByCloudId.get(event.segmentId);
    if (!piece && !event.isFinal && this.current.mode === "cloud") {
      // Partials come only for the segment being spoken.
      piece = this.current;
      this.pieceByCloudId.set(event.segmentId, piece);
    }
    if (!piece || piece.done || piece.mode !== "cloud") return;
    if (!event.isFinal) {
      this.emitPartial(piece, event.transcript);
      return;
    }
    this.pieceByCloudId.delete(event.segmentId);
    this.provider.noteSuccess();
    this.finish(piece, { ...event, provider: this.provider.id });
  }

  private handleCloudError(error: unknown): void {
    const reason = describeSttError(error);
    this.provider.noteFailure(reason);
    // The cloud is out for now: every piece it still owes goes to the local model.
    for (const piece of [...this.pending, this.current]) {
      if (piece.mode === "cloud" && !piece.done && piece.chunks.length > 0) {
        this.hearLocally(piece, reason);
      }
    }
  }

  /** The local model hears the whole piece: what was said so far, then the rest as it comes. */
  private hearLocally(piece: Piece, reason: string): void {
    piece.mode = "local";
    piece.fallbackReason = reason;
    const session = this.createLocal();
    const hearing: LocalHearing = { session, ready: false, resampler: null };
    piece.local = hearing;
    session.on("transcript", (event) => {
      if (piece.done) return;
      if (event.isFinal) {
        session.close();
        this.finish(piece, { ...event, provider: "local", fallbackReason: reason });
        return;
      }
      this.emitPartial(piece, event.transcript);
    });
    session.on("error", (error) => {
      session.close();
      this.failLocal(piece, error);
    });
    void this.connectLocal(piece, hearing);
  }

  private async connectLocal(piece: Piece, hearing: LocalHearing): Promise<void> {
    const { session } = hearing;
    try {
      await session.connect();
    } catch (error) {
      this.failLocal(piece, error);
      return;
    }
    if (piece.done) {
      session.close();
      return;
    }
    if (session.requiredSampleRate !== this.requiredSampleRate) {
      hearing.resampler = new Pcm16MonoResampler({
        inputRate: this.requiredSampleRate,
        outputRate: session.requiredSampleRate,
      });
    }
    hearing.ready = true;
    for (const chunk of piece.chunks) appendLocal(hearing, chunk);
    if (piece.committed) session.commit();
  }

  private failLocal(piece: Piece, error: unknown): void {
    if (piece.done) return;
    piece.done = true;
    this.pending = this.pending.filter((candidate) => candidate !== piece);
    this.emit("error", error);
  }

  private emitPartial(piece: Piece, transcript: string): void {
    this.emit("transcript", { segmentId: piece.id, transcript, isFinal: false });
  }

  private finish(piece: Piece, event: Omit<StreamingTranscriptionEvent, "segmentId" | "isFinal">) {
    piece.done = true;
    piece.chunks = [];
    this.pending = this.pending.filter((candidate) => candidate !== piece);
    this.emit("transcript", { ...event, segmentId: piece.id, isFinal: true });
  }
}

function newPiece(): Piece {
  return { id: uuidv4(), chunks: [], mode: "cloud", committed: false, done: false, local: null };
}

function appendLocal(hearing: LocalHearing, pcm16: Buffer): void {
  const audio = hearing.resampler ? hearing.resampler.processChunk(pcm16) : pcm16;
  if (audio.length > 0) hearing.session.appendPcm16(audio);
}
