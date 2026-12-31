export type Quality = "full" | "small";
export type QualityMode = "auto" | Quality;

export interface QualityState {
  mode: QualityMode;
  /** What plays now. */
  playing: Quality;
}

/** Bits per second. The link gets some room, because a video needs more at some moments. */
const COMFORTABLE = 1.5;

/**
 * Whether the original of a video plays or its small copy. Auto starts with the small copy when the
 * link has little room for the original, and goes down to it when the link falls behind. It never
 * goes back up, so a link at the edge does not make the player jump between the two.
 */
export class QualityChoice {
  private state: QualityState = { mode: "auto", playing: "full" };
  /** Bits per second the original needs, null while the host offers no small copy. */
  private needed: number | null = null;
  private started = false;
  private refused = false;

  constructor(private readonly onChange: (state: QualityState | null) => void) {}

  /** Null while there is nothing to choose. */
  get current(): QualityState | null {
    return this.needed === null ? null : this.state;
  }

  get playing(): Quality {
    return this.state.playing;
  }

  offer(neededBitsPerSecond: number | null, speed: number | null): void {
    this.needed = neededBitsPerSecond;
    if (neededBitsPerSecond === null) this.state = { ...this.state, playing: "full" };
    this.onChange(this.current);
    this.linkMeasured(speed);
  }

  /** Bits per second the link carries, null while unknown. */
  linkMeasured(speed: number | null): void {
    const { mode, playing } = this.state;
    if (mode !== "auto" || this.needed === null || this.refused || speed === null) return;
    const limit = this.started ? this.needed : this.needed * COMFORTABLE;
    const isStart = !this.started;
    this.started = true;
    if (speed < limit) this.set({ mode, playing: "small" });
    else if (isStart && playing === "small") this.set({ mode, playing: "full" });
  }

  choose(mode: QualityMode, speed: number | null): void {
    this.refused = false;
    this.started = false;
    this.set({ mode, playing: mode === "auto" ? this.state.playing : mode });
    this.linkMeasured(speed);
  }

  /** The small copy does not come or does not play here: the original has to do. */
  giveUpSmall(): void {
    this.refused = true;
    this.set({ mode: this.state.mode === "auto" ? "auto" : "full", playing: "full" });
  }

  private set(state: QualityState): void {
    if (state.mode === this.state.mode && state.playing === this.state.playing) return;
    this.state = state;
    this.onChange(this.current);
  }
}
