export interface AudioEngineCallbacks {
  onCaptureData(pcm: Uint8Array): void;
  onVolumeLevel(level: number): void;
  onInterruption?(): void;
  onCaptureAvailabilityChange?(available: boolean): void;
}

export interface AudioPlaybackSource {
  arrayBuffer(): Promise<ArrayBuffer>;
  size: number;
  type: string;
}

export interface CaptureEffectInfo {
  /** "on", "off" or "unavailable". */
  state: string;
  implementor?: string;
  wasOn?: boolean;
  control?: boolean;
}

/** What the running capture used (Android voice): mic source and its effects. */
export interface CaptureInfo {
  source: string;
  route: string | null;
  echoCanceler: CaptureEffectInfo;
  noiseSuppressor: CaptureEffectInfo;
  gainControl: CaptureEffectInfo;
}

export interface AudioCaptureStopOptions {
  /** Drop any in-flight native capture frames instead of draining them before stop resolves. */
  discard?: boolean;
}

export interface AudioEngine {
  initialize(): Promise<void>;
  destroy(): Promise<void>;

  startCapture(): Promise<void>;
  stopCapture(options?: AudioCaptureStopOptions): Promise<void>;
  /** What the running capture used; absent or null where the platform does not say. */
  captureInfo?(): CaptureInfo | null;
  toggleMute(): boolean;
  isMuted(): boolean;

  play(audio: AudioPlaybackSource, signal?: AbortSignal): Promise<number>;
  stop(): void;
  clearQueue(): void;
  isPlaying(): boolean;
}

export interface AudioEngineOptions {
  traceLabel?: string;
  captureMode?: "conversation" | "dictation";
}

export type AudioCaptureStartFailure =
  | "permissionDenied"
  | "insecureContext"
  | "unsupported"
  | "noMicrophone"
  | "startFailed";

export class AudioCaptureStartError extends Error {
  constructor(
    readonly reason: AudioCaptureStartFailure,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "AudioCaptureStartError";
  }
}

export function microphonePermissionDenied(cause?: unknown): AudioCaptureStartError {
  return new AudioCaptureStartError(
    "permissionDenied",
    "Allow microphone access in system settings and try again.",
    { cause },
  );
}
