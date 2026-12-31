/** Everything is asked for in runs of whole blocks. */
export const BLOCK_BYTES = 64 * 1024;
const MAX_PIECE_BLOCKS = 8;
/**
 * Chat messages and a jump wait behind the pieces on their way, so little may queue on the link.
 * A host far away needs more on its way to fill the link, so there the queue may be longer.
 */
const SHORT_QUEUE = { ms: 50, ofDistance: 1 / 3 };
const LONG_QUEUE = { ms: 200, ofDistance: 1.5 };
const SPEED_SAMPLES = 16;
/** Fewer than the pieces that are on their way at once would say more about the distance. */
const SPEED_MIN_PIECES = 3;
/** By then the phone may be on another network. */
const SPEED_VALID_MS = 10 * 60_000;

export interface PieceArrival {
  askedAt: number;
  arrivedAt: number;
  bytes: number;
}

/** What one link to a host carries, learned from every piece that comes over it. */
export class LinkPace {
  /** How many blocks the next request asks for. */
  pieceBlocks = 1;
  /** The quickest answer so far: how far away the host is. What a piece takes beyond it is queue. */
  private distanceMs = Infinity;
  private lastArrivalAt = -Infinity;
  private samples: { bytes: number; ms: number }[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) {}

  arrived({ askedAt, arrivedAt, bytes }: PieceArrival): void {
    this.adaptPiece(arrivedAt - askedAt, Math.ceil(bytes / BLOCK_BYTES));
    // A piece that found the link empty mostly waited for the host. One asked for early enough to
    // come right behind another took what the link needs for its bytes.
    if (askedAt + this.distanceMs <= this.lastArrivalAt) {
      this.samples.push({ bytes, ms: arrivedAt - this.lastArrivalAt });
      if (this.samples.length > SPEED_SAMPLES) this.samples.shift();
    }
    this.lastArrivalAt = arrivedAt;
    for (const listener of this.listeners) listener();
  }

  /** The next connection may take another way, and a slower one. */
  lost(): void {
    this.distanceMs = Infinity;
    this.pieceBlocks = 1;
    this.lastArrivalAt = -Infinity;
    this.samples = [];
  }

  /** Bits per second, or null while too little came over the link to say how much it carries. */
  speed(): number | null {
    if (this.now() - this.lastArrivalAt > SPEED_VALID_MS) return null;
    let bytes = 0;
    let ms = 0;
    for (const sample of this.samples) {
      bytes += sample.bytes;
      ms += sample.ms;
    }
    const enough = SPEED_MIN_PIECES * this.pieceBlocks * BLOCK_BYTES;
    return bytes < enough ? null : (bytes * 8000) / Math.max(ms, 1);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private adaptPiece(tookMs: number, blocks: number): void {
    const isFirst = this.distanceMs === Infinity;
    this.distanceMs = Math.min(this.distanceMs, tookMs);
    if (isFirst || blocks !== this.pieceBlocks) return;
    const queuedMs = tookMs - this.distanceMs;
    if (queuedMs < Math.max(SHORT_QUEUE.ms, this.distanceMs * SHORT_QUEUE.ofDistance)) {
      if (this.pieceBlocks === MAX_PIECE_BLOCKS) return;
      this.pieceBlocks *= 2;
      // Small pieces from a host far away leave the link idle, and make it look slow.
      this.samples = [];
    } else if (queuedMs > Math.max(LONG_QUEUE.ms, this.distanceMs * LONG_QUEUE.ofDistance)) {
      this.pieceBlocks = Math.max(1, this.pieceBlocks / 2);
    }
  }
}
