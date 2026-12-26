import { execFile } from "node:child_process";

/**
 * What the pty's line discipline says about the line its program reads next.
 * - `true`: echo off in canonical mode. The program reads a hidden line: sudo, `read -s`, getpass.
 * - `false`: echo on in canonical mode. Typed text shows on screen.
 * - `null`: raw mode, or the settings could not be read. A shell's line editor, a full-screen
 *   program or a relay such as ssh or tmux owns the keys, so the pty cannot tell.
 */
export type SecretInput = boolean | null;

/** `stty -a` prints the same flag words on Linux and macOS: `icanon`/`-icanon`, `echo`/`-echo`. */
export function parseSttySecretInput(output: string): SecretInput {
  const words = new Set(output.split(/[\s;]+/));
  if (!words.has("icanon")) return null;
  if (words.has("-echo")) return true;
  if (words.has("echo")) return false;
  return null;
}

const STTY = "/bin/stty";
const STTY_TIMEOUT_MS = 1000;

/**
 * Reads the settings of the pty's slave side. Node has no `tcgetattr`, and on macOS the master
 * side does not report the slave's settings, so this asks `stty` about the slave device itself.
 */
export function readPtySecretInput(
  ptsName: string,
  platform: NodeJS.Platform = process.platform,
): Promise<SecretInput> {
  const deviceFlag = platform === "linux" ? "-F" : "-f";
  return new Promise((resolve) => {
    execFile(
      STTY,
      ["-a", deviceFlag, ptsName],
      { timeout: STTY_TIMEOUT_MS, env: { LC_ALL: "C" } },
      (error, stdout) => resolve(error ? null : parseSttySecretInput(stdout)),
    );
  });
}

export interface SecretInputWatcherTimers {
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
}

export interface SecretInputWatcherOptions {
  read: () => Promise<SecretInput>;
  onChange: (value: SecretInput) => void;
  timers?: SecretInputWatcherTimers;
  now?: () => number;
}

/** A program turns echo off, prints its prompt, then waits: look a moment after the first output. */
const QUIET_MS = 80;
/** Each look spawns `stty`; a terminal that never goes quiet is looked at twice a second. */
const MIN_SPACING_MS = 500;
/** One more look after the first: `stty -echo` can land just after the output that triggered it. */
const CONFIRM_MS = 600;

/**
 * Follows a pty's secret-input state. Looks only after output or input, so an idle terminal
 * costs nothing.
 */
export class SecretInputWatcher {
  private readonly read: () => Promise<SecretInput>;
  private readonly onChange: (value: SecretInput) => void;
  private readonly timers: SecretInputWatcherTimers;
  private readonly now: () => number;
  private value: SecretInput = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private confirmTimer: ReturnType<typeof setTimeout> | null = null;
  private lastReadAt = Number.NEGATIVE_INFINITY;
  private readsStarted = 0;
  private readsApplied = 0;
  private disposed = false;

  constructor(options: SecretInputWatcherOptions) {
    this.read = options.read;
    this.onChange = options.onChange;
    this.timers = options.timers ?? { setTimeout, clearTimeout };
    this.now = options.now ?? Date.now;
  }

  /** Output or input happened. */
  poke(): void {
    if (this.disposed || this.timer) return;
    this.clearConfirm();
    const delay = Math.max(QUIET_MS, this.lastReadAt + MIN_SPACING_MS - this.now());
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.look().then(() => this.scheduleConfirm());
    }, delay);
  }

  /** Looks now, for a caller that needs the current state (a capture). */
  refresh(): Promise<SecretInput> {
    return this.look();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.clearConfirm();
  }

  private async look(): Promise<SecretInput> {
    if (this.disposed) return this.value;
    const order = ++this.readsStarted;
    this.lastReadAt = this.now();
    const value = await this.read();
    // A slower earlier read never overwrites a later one.
    if (this.disposed || order < this.readsApplied) return this.value;
    this.readsApplied = order;
    if (value !== this.value) {
      this.value = value;
      this.onChange(value);
    }
    return value;
  }

  private scheduleConfirm(): void {
    if (this.disposed || this.timer || this.confirmTimer) return;
    this.confirmTimer = this.timers.setTimeout(() => {
      this.confirmTimer = null;
      if (!this.timer) void this.look();
    }, CONFIRM_MS);
  }

  private clearConfirm(): void {
    if (this.confirmTimer) this.timers.clearTimeout(this.confirmTimer);
    this.confirmTimer = null;
  }
}
