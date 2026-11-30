/**
 * When voice mode turns speech into turns: the mic flow. "Always listening" (the default) hears
 * every word, as before. "Wake word" sleeps the mic while the agent works and opens it for a
 * short reply window after the agent speaks; any other time a wake (the wake word, a tap) opens it.
 * Closed means audio is dropped before the VAD and STT: no turns, no transcription cost, no stray
 * sends from road noise.
 *
 * Owns no audio. The voice session feeds it what happens (a message went out, speech plays, the
 * owner talks, a short word is expected) and asks `acceptsAudio` for every chunk.
 */

export type VoiceListenMode = "always" | "wake";

export type VoiceListenStateName = "listening" | "asleep" | "reply_window" | "waiting_for_wake";

export interface VoiceListenState {
  state: VoiceListenStateName;
  mode: VoiceListenMode;
  /** `reply_window` only: the whole window and what is left of it when this was sent. */
  windowMs?: number;
  remainingMs?: number;
}

export const DEFAULT_REPLY_WINDOW_SECONDS = 8;
export const DEFAULT_REPLY_WINDOW_MS = DEFAULT_REPLY_WINDOW_SECONDS * 1000;
/** A wake, voice turning on, or the owner's own words give at least this long to speak. */
export const MIN_WAKE_WINDOW_MS = 8000;
/**
 * The mic stays open this long after the window ends. Speech that started inside the window is
 * confirmed by the VAD up to 800 ms after it starts; without the grace the last-second word would
 * be cut before it became a turn.
 */
export const WINDOW_CLOSE_GRACE_MS = 1000;

export interface VoiceMicFlowDeps {
  getMode(): VoiceListenMode;
  getReplyWindowMs(): number;
  emit(state: VoiceListenState): void;
  /** The mic just closed: drop audio held for the next turn so it never joins a later one. */
  onClosed(): void;
  now?: () => number;
}

type Phase = "open" | "asleep" | "waiting_for_wake";

export class VoiceMicFlow {
  private readonly deps: VoiceMicFlowDeps;
  private readonly now: () => number;
  /** The app opted in (`set_voice_mode` with `micFlow`) and voice is on. */
  private active = false;
  private mode: VoiceListenMode = "always";
  private phase: Phase = "open";
  /** How long the open mic waits in quiet before it closes; set by what opened it. */
  private windowMs = MIN_WAKE_WINDOW_MS;
  private deadline: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ownerTurn = false;
  private playing = false;
  private expectingInput = false;
  private accepting = true;
  private lastEmitted: string | null = null;

  constructor(deps: VoiceMicFlowDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** Voice is on. `enabled`: the app shows the states and can wake the mic. */
  start(enabled: boolean): void {
    this.stop();
    this.active = enabled;
    if (!enabled) return;
    this.mode = this.deps.getMode();
    this.open(MIN_WAKE_WINDOW_MS);
  }

  /** Voice is off: nothing runs and nothing is sent until the next start. */
  stop(): void {
    this.clearTimer();
    this.active = false;
    this.phase = "open";
    this.ownerTurn = false;
    this.playing = false;
    this.expectingInput = false;
    this.accepting = true;
    this.lastEmitted = null;
  }

  /** Every chunk asks this; a closed mic drops the chunk. */
  acceptsAudio(): boolean {
    if (!this.active) return true;
    this.syncMode();
    return this.accepting;
  }

  /** A spoken message went to the agent: the mic sleeps until the agent answers. */
  messageSent(): void {
    if (!this.active || this.mode !== "wake") return;
    this.phase = "asleep";
    this.update();
  }

  /** The agent's run ended. A reply with no speech still hands the turn back. */
  agentRunEnded(): void {
    if (!this.active || this.phase !== "asleep") return;
    this.open(this.deps.getReplyWindowMs());
  }

  /**
   * What voice is doing. `playing`: speech is being played (the agent's reply, a question, a
   * read-back). `expectingInput`: a short word may come next (a held message, over-mode text, a
   * read-back waiting for yes); the mic stays open without a countdown.
   */
  setActivity(activity: { playing: boolean; expectingInput: boolean }): void {
    if (!this.active) return;
    const startedPlaying = activity.playing && !this.playing;
    const stoppedPlaying = !activity.playing && this.playing;
    this.playing = activity.playing;
    this.expectingInput = activity.expectingInput;
    if (startedPlaying && this.mode === "wake") {
      // The agent answers (or asks): the owner may talk over it and answer after it.
      this.phase = "open";
    }
    if (stoppedPlaying && this.phase === "open") {
      this.windowMs = this.deps.getReplyWindowMs();
      this.clearTimer();
    }
    this.update();
  }

  ownerSpeechStarted(): void {
    if (!this.active) return;
    this.ownerTurn = true;
    if (this.mode === "wake") this.phase = "open";
    this.update();
  }

  /** The owner's utterance was transcribed and handled (sent, held, a command, or noise). */
  ownerTurnEnded(): void {
    if (!this.active || !this.ownerTurn) return;
    this.ownerTurn = false;
    if (this.phase === "open") {
      this.windowMs = Math.max(this.deps.getReplyWindowMs(), MIN_WAKE_WINDOW_MS);
      this.clearTimer();
    }
    this.update();
  }

  /** The wake word or a tap. Returns true when the mic was closed and is now open. */
  wake(): boolean {
    if (!this.active) return false;
    this.syncMode();
    if (this.mode !== "wake") return false;
    const wasClosed = this.phase !== "open";
    this.open(MIN_WAKE_WINDOW_MS);
    return wasClosed;
  }

  private open(minWindowMs: number): void {
    this.phase = "open";
    this.windowMs = Math.max(this.deps.getReplyWindowMs(), minWindowMs);
    this.clearTimer();
    this.update();
  }

  /** A settings change applies at the next chunk. */
  private syncMode(): void {
    const mode = this.deps.getMode();
    if (mode === this.mode) return;
    this.mode = mode;
    this.phase = "open";
    this.windowMs = Math.max(this.deps.getReplyWindowMs(), MIN_WAKE_WINDOW_MS);
    this.clearTimer();
    this.update();
  }

  private get busy(): boolean {
    return this.ownerTurn || this.playing || this.expectingInput;
  }

  private update(): void {
    if (!this.active) return;
    const counting = this.mode === "wake" && this.phase === "open" && !this.busy;
    if (!counting) {
      this.clearTimer();
    } else if (this.deadline === null) {
      this.deadline = this.now() + this.windowMs;
      this.timer = setTimeout(() => this.expire(), this.windowMs + WINDOW_CLOSE_GRACE_MS);
    }

    const accepting = this.mode === "always" || this.busy || this.phase === "open";
    const closed = this.accepting && !accepting;
    this.accepting = accepting;
    if (closed) this.deps.onClosed();
    this.emitState();
  }

  private expire(): void {
    this.timer = undefined;
    this.deadline = null;
    if (!this.active || this.phase !== "open" || this.busy) return;
    this.phase = "waiting_for_wake";
    this.update();
  }

  private clearTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.deadline = null;
  }

  private currentState(): VoiceListenState {
    const { mode } = this;
    if (mode === "always" || this.busy) return { state: "listening", mode };
    if (this.phase === "asleep") return { state: "asleep", mode };
    if (this.phase === "waiting_for_wake") return { state: "waiting_for_wake", mode };
    const remainingMs = Math.max(0, (this.deadline ?? this.now()) - this.now());
    return { state: "reply_window", mode, windowMs: this.windowMs, remainingMs };
  }

  private emitState(): void {
    const state = this.currentState();
    // A reply window restarted by new activity is a new window even with the same numbers.
    const key = `${state.state}:${state.mode}:${state.windowMs ?? ""}:${this.deadline ?? ""}`;
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    this.deps.emit(state);
  }
}
