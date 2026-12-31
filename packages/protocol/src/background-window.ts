/** Wire size of one background piece. The most a chat frame can find in front of it at the least window. */
export const BACKGROUND_PIECE_BYTES = 64 * 1024;
const MAX_WINDOW_BYTES = 4 * 1024 * 1024;
/** How long pieces may wait on the link beyond its own travel time before the window shrinks. */
const TARGET_QUEUE_MS = 750;
/** The least travel time is forgotten after one to two of these, so a changed route is learned. */
const TRAVEL_TIME_MEMORY_MS = 60_000;

/**
 * How much bulky output may be on a link at once. A socket's own buffer cannot answer that: the
 * kernel, an SSH tunnel and a relay each hold megabytes the sender no longer sees. So the peer
 * confirms every piece, and the window follows the time that takes: it grows while pieces only
 * take the link's travel time and halves once they queue. LEDBAT (RFC 6817) works the same way.
 */
export class BackgroundWindow {
  private readonly inFlight: Array<{ bytes: number; sentAt: number }> = [];
  private inFlightBytes = 0;
  private windowBytes = 2 * BACKGROUND_PIECE_BYTES;
  private shrunkAt = -Infinity;
  private travelMs = Infinity;
  private previousTravelMs = Infinity;
  private travelSince = -Infinity;

  constructor(private readonly now: () => number) {}

  admits(bytes: number): boolean {
    return this.inFlight.length === 0 || this.inFlightBytes + bytes <= this.windowBytes;
  }

  sent(bytes: number): void {
    this.inFlight.push({ bytes, sentAt: this.now() });
    this.inFlightBytes += bytes;
  }

  /** The peer has the oldest piece in flight. False when it confirms one that was never sent. */
  confirm(): boolean {
    const piece = this.inFlight.shift();
    if (!piece) return false;
    const now = this.now();
    const tookMs = now - piece.sentAt;
    if (now - this.travelSince > TRAVEL_TIME_MEMORY_MS) {
      this.previousTravelMs = this.travelMs;
      this.travelMs = Infinity;
      this.travelSince = now;
    }
    this.travelMs = Math.min(this.travelMs, tookMs);

    const queuedMs = tookMs - Math.min(this.travelMs, this.previousTravelMs);
    if (queuedMs > TARGET_QUEUE_MS) {
      // Pieces sent before the last cut still carry the old window's delay.
      if (piece.sentAt >= this.shrunkAt) {
        this.windowBytes = Math.max(BACKGROUND_PIECE_BYTES, this.windowBytes / 2);
        this.shrunkAt = now;
      }
    } else if (this.inFlightBytes + BACKGROUND_PIECE_BYTES > this.windowBytes) {
      this.windowBytes = Math.min(MAX_WINDOW_BYTES, this.windowBytes + piece.bytes);
    }
    this.inFlightBytes -= piece.bytes;
    return true;
  }
}
