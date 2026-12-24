// What the realtime cloud speech-to-text clients share. A segment (the audio between two commits of
// a session, one turn in voice mode) gets its own WebSocket: voice sends audio only while the owner
// talks, so there is no idle connection to keep alive, and every answer belongs to one segment. A
// provider only speaks its own protocol (`SttSegmentSocket`).
import { EventEmitter } from "node:events";
import type pino from "pino";
import { v4 as uuidv4 } from "uuid";
import { WebSocket } from "ws";

import type {
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech-provider.js";

export class CloudSttError extends Error {
  constructor(
    message: string,
    /** Short and safe to log: the service's error type, an HTTP status, or what timed out. */
    readonly reason: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface SttSegmentEvents {
  onPartial(text: string): void;
  onFinal(text: string): void;
  onError(error: CloudSttError): void;
}

export interface SttSegment {
  appendPcm16(pcm16: Buffer): void;
  /** No more audio: the segment answers with `onFinal` or `onError`. */
  commit(): void;
  close(): void;
}

export interface SttSegmentSocketParams {
  /** The service's name in error messages. */
  service: string;
  url: string;
  headers: Record<string, string>;
  /** The message that says the service takes audio now, and the one that ends the segment. */
  readyMessage: string;
  finalMessage: string;
  /** How long the service may stay silent: until ready, and from the commit to the final text. */
  responseTimeoutMs: number;
  events: SttSegmentEvents;
}

/** One segment's socket: audio queues until the service is ready, and silence fails it. */
export abstract class SttSegmentSocket implements SttSegment {
  private readonly socket: WebSocket;
  private ready = false;
  private readonly waiting: string[] = [];
  private finished = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The segment is committed and its final text is still to come. */
  protected awaitingFinal = false;

  constructor(private readonly params: SttSegmentSocketParams) {
    this.socket = new WebSocket(params.url, { headers: params.headers });
    this.armTimer(`no ${params.readyMessage}`);
    this.socket.on("message", (data) => {
      if (this.finished) return;
      let message: unknown;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (typeof message === "object" && message !== null) {
        this.handleMessage(message as Record<string, unknown>);
      }
    });
    this.socket.on("error", (error) => {
      // `Unexpected server response: 401` when the key or quota is refused at the upgrade.
      const status = /Unexpected server response: (\d+)/.exec(error.message)?.[1];
      this.fail(`${params.service} connection failed: ${error.message}`, status ?? "network", {
        cause: error,
      });
    });
    this.socket.on("close", (code) => {
      this.fail(`${params.service} closed the connection (${code})`, `closed ${code}`);
    });
  }

  abstract appendPcm16(pcm16: Buffer): void;
  abstract commit(): void;
  protected abstract handleMessage(message: Record<string, unknown>): void;
  protected abstract createError(
    message: string,
    reason: string,
    options?: ErrorOptions,
  ): CloudSttError;

  close(): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    this.socket.terminate();
  }

  protected get isFinished(): boolean {
    return this.finished;
  }

  protected get events(): SttSegmentEvents {
    return this.params.events;
  }

  /** Sends once the service is ready, in order. */
  protected send(message: Record<string, unknown>): void {
    const json = JSON.stringify(message);
    if (this.ready) this.socket.send(json);
    else this.waiting.push(json);
  }

  /** Sends at once: the setup that has to precede the ready message. */
  protected sendNow(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(message));
  }

  protected markReady(): void {
    this.ready = true;
    clearTimeout(this.timer);
    for (const json of this.waiting.splice(0)) this.socket.send(json);
    if (this.awaitingFinal) this.armFinalTimer();
  }

  protected armFinalTimer(): void {
    this.armTimer(`no ${this.params.finalMessage}`);
  }

  protected finish(text: string): void {
    this.finished = true;
    clearTimeout(this.timer);
    this.socket.close(1000);
    this.params.events.onFinal(text);
  }

  protected fail(message: string, reason: string, options?: ErrorOptions): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    this.socket.terminate();
    this.params.events.onError(this.createError(message, reason, options));
  }

  private armTimer(what: string): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.fail(
        `${this.params.service} gave ${what} within ${this.params.responseTimeoutMs} ms`,
        `timeout: ${what}`,
      );
    }, this.params.responseTimeoutMs);
  }
}

export interface SegmentedSttSessionParams {
  /** Stamped on every transcript. */
  provider: string;
  requiredSampleRate: number;
  logger: pino.Logger;
  openSegment: (events: SttSegmentEvents) => SttSegment;
}

/** A transcription session made of one cloud segment per commit, each opened at its first audio. */
export class SegmentedSttSession extends EventEmitter implements StreamingTranscriptionSession {
  readonly requiredSampleRate: number;
  private connected = false;
  private segmentId = uuidv4();
  private previousSegmentId: string | null = null;
  private current: SttSegment | null = null;
  private readonly open = new Set<SttSegment>();

  constructor(private readonly params: SegmentedSttSessionParams) {
    super();
    this.requiredSampleRate = params.requiredSampleRate;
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

  private openSegment(id: string): SttSegment {
    const segment: SttSegment = this.params.openSegment({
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
        this.params.logger.warn({ reason: error.reason, segmentId: id }, error.message);
        this.emit("error", Object.assign(error, { segmentId: id }));
      },
    });
    this.open.add(segment);
    return segment;
  }

  private emitTranscript(event: StreamingTranscriptionEvent): void {
    this.emit("transcript", { ...event, provider: this.params.provider });
  }
}
