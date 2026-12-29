/** Longer than a double tap or a finger that bounces, shorter than a second thought. */
const SAME_TAP_WINDOW_MS = 600;

/**
 * Keeps one press of Send from pressing what takes its place. The box empties on Send, so Stop or
 * Voice mode lands under the finger that is still there: the second tap of a double tap, or the
 * release of a long press, would stop the turn it has just started.
 */
export class SendTapGuard {
  private sentAt = Number.NEGATIVE_INFINITY;
  private coverLeftAt = Number.NEGATIVE_INFINITY;
  private held = false;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** The Send button was pressed. */
  sent(): void {
    this.sentAt = this.now();
  }

  /** The Send button sent on a long press; the finger is still down until `released`. */
  sentWhileHeld(): void {
    this.held = true;
  }

  released(): void {
    if (!this.held) return;
    this.held = false;
    this.sentAt = this.now();
  }

  /**
   * The queue's list, which covers the message box on a phone, went away by itself. A tap meant for
   * it lands on the box.
   */
  coverLeft(): void {
    this.coverLeftAt = this.now();
  }

  /** Whether a press on Send is one of its own. */
  allowsSend(): boolean {
    return this.now() - this.coverLeftAt >= SAME_TAP_WINDOW_MS;
  }

  /** Whether a press on Stop or Voice mode is one of its own. */
  allowsPress(): boolean {
    return !this.held && this.allowsSend() && this.now() - this.sentAt >= SAME_TAP_WINDOW_MS;
  }
}
