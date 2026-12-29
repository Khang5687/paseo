/** Everything is cached and counted in blocks; one request to the host asks for a run of them. */
export const BLOCK_BYTES = 64 * 1024;
const MAX_PIECE_BLOCKS = 8;
/** Pieces asked for beyond the one the player waits for. The rest of the file waits for the player. */
const PIECES_AHEAD = 2;
/**
 * Chat messages and a jump wait behind the pieces on their way, so little may queue on the link.
 * A host far away needs more on its way to fill the link, so there the queue may be longer.
 */
const SHORT_QUEUE = { ms: 50, ofDistance: 1 / 3 };
const LONG_QUEUE = { ms: 200, ofDistance: 1.5 };
const CACHE_BLOCKS = (32 * 1024 * 1024) / BLOCK_BYTES;
/** About half a minute in all: long enough for a phone to change networks. */
const RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 15000];

/** The file is not the one the player started with. Reading on would mix two versions. */
export class HostFileChangedError extends Error {
  constructor() {
    super("The file changed on the host.");
    this.name = "HostFileChangedError";
  }
}

export interface HostFileOptions {
  size: number;
  /** Reads one part from the host. Rejects with `HostFileChangedError` for another version. */
  readPart(offset: number, length: number): Promise<Uint8Array>;
  /** Whether asking again can help: true for a lost connection, false when the host said no. */
  canRetry(error: unknown): boolean;
  /** Called once when every byte has arrived, for files of at most `keepWholeBytes`. */
  onWhole?: (bytes: Uint8Array) => void;
  keepWholeBytes?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

/**
 * A file on the host, read in pieces as a player asks for them. Pieces grow and shrink with the
 * link. A block that arrived stays in memory, so a player that reads a part twice, as they do for
 * the index of a video, costs the link nothing.
 */
export class HostFile {
  readonly size: number;
  private readonly cache = new Map<number, Uint8Array>();
  private readonly pending = new Map<number, Promise<Uint8Array>>();
  private readonly blockCount: number;
  private readonly cacheBlocks: number;
  private pieceBlocks = 1;
  /** The quickest answer so far: how far away the host is. What a piece takes beyond it is queue. */
  private distanceMs = Infinity;
  private wholeReported = false;
  private closed = false;

  constructor(private readonly options: HostFileOptions) {
    this.size = options.size;
    this.blockCount = Math.ceil(options.size / BLOCK_BYTES);
    const keepsWhole = options.onWhole && options.size <= (options.keepWholeBytes ?? 0);
    this.cacheBlocks = keepsWhole ? Math.max(CACHE_BLOCKS, this.blockCount) : CACHE_BLOCKS;
  }

  close(): void {
    this.closed = true;
    this.cache.clear();
  }

  /** The bytes from `start` up to `end`. It reads ahead only while the caller takes them. */
  async *stream(start: number, end: number): AsyncGenerator<Uint8Array> {
    const lastBlock = Math.ceil(end / BLOCK_BYTES);
    let position = start;
    while (position < end) {
      const index = Math.floor(position / BLOCK_BYTES);
      this.request(index, lastBlock);
      const block = await this.block(index);
      const blockStart = index * BLOCK_BYTES;
      const to = Math.min(BLOCK_BYTES, end - blockStart);
      yield block.subarray(position - blockStart, to);
      position = blockStart + to;
    }
  }

  private block(index: number): Uint8Array | Promise<Uint8Array> {
    const cached = this.cache.get(index);
    if (cached) {
      this.cache.delete(index);
      this.cache.set(index, cached);
      return cached;
    }
    const pending = this.pending.get(index);
    if (!pending) throw new Error("The file is closed.");
    return pending;
  }

  /** Asks for `first` and for whole pieces after it, skipping blocks that are here or on the way. */
  private request(first: number, lastBlock: number): void {
    if (this.closed) return;
    const windowEnd = Math.min(lastBlock, first + 1 + this.pieceBlocks * PIECES_AHEAD);
    let index = first;
    while (index < windowEnd) {
      if (!this.isMissing(index)) {
        index += 1;
        continue;
      }
      let count = 1;
      while (
        count < this.pieceBlocks &&
        index + count < windowEnd &&
        this.isMissing(index + count)
      ) {
        count += 1;
      }
      // A short run at the edge of the window waits until it is a whole piece.
      const cutShort = count < this.pieceBlocks && index + count === windowEnd;
      if (index > first && cutShort && windowEnd < lastBlock) return;
      this.requestPiece(index, count);
      index += count;
    }
  }

  private isMissing(index: number): boolean {
    return !this.cache.has(index) && !this.pending.has(index);
  }

  private requestPiece(first: number, count: number): void {
    const piece = this.readPiece(first, count);
    for (let offset = 0; offset < count; offset += 1) {
      const block = piece.then((bytes) =>
        bytes.subarray(offset * BLOCK_BYTES, (offset + 1) * BLOCK_BYTES),
      );
      // Nobody may be waiting for a block read ahead; whoever is gets the error themselves.
      block.catch(() => undefined);
      this.pending.set(first + offset, block);
    }
    const settle = (bytes: Uint8Array | null) => {
      for (let offset = 0; offset < count; offset += 1) {
        this.pending.delete(first + offset);
        if (bytes && !this.closed) {
          this.cache.set(
            first + offset,
            bytes.subarray(offset * BLOCK_BYTES, (offset + 1) * BLOCK_BYTES),
          );
        }
      }
      this.trimCache();
      this.reportWhole();
    };
    piece.then(settle, () => settle(null));
  }

  private async readPiece(first: number, count: number): Promise<Uint8Array> {
    const offset = first * BLOCK_BYTES;
    const length = Math.min(count * BLOCK_BYTES, this.size - offset);
    const now = this.options.now ?? Date.now;
    const wait = this.options.wait ?? sleep;
    for (let attempt = 0; ; attempt += 1) {
      const askedAt = now();
      try {
        const bytes = await this.options.readPart(offset, length);
        if (bytes.byteLength !== length) throw new HostFileChangedError();
        this.adaptPiece(now() - askedAt, count);
        return bytes;
      } catch (error) {
        // The next connection may take another way, and a slower one.
        this.distanceMs = Infinity;
        this.pieceBlocks = 1;
        const delay = RETRY_DELAYS_MS[attempt];
        if (delay === undefined || this.closed || !this.options.canRetry(error)) throw error;
        await wait(delay);
        if (this.closed) throw error;
      }
    }
  }

  private adaptPiece(tookMs: number, count: number): void {
    const isFirst = this.distanceMs === Infinity;
    this.distanceMs = Math.min(this.distanceMs, tookMs);
    if (isFirst || count !== this.pieceBlocks) return;
    const queuedMs = tookMs - this.distanceMs;
    if (queuedMs < Math.max(SHORT_QUEUE.ms, this.distanceMs * SHORT_QUEUE.ofDistance)) {
      this.pieceBlocks = Math.min(MAX_PIECE_BLOCKS, this.pieceBlocks * 2);
    } else if (queuedMs > Math.max(LONG_QUEUE.ms, this.distanceMs * LONG_QUEUE.ofDistance)) {
      this.pieceBlocks = Math.max(1, this.pieceBlocks / 2);
    }
  }

  private trimCache(): void {
    for (const index of this.cache.keys()) {
      if (this.cache.size <= this.cacheBlocks) return;
      this.cache.delete(index);
    }
  }

  private reportWhole(): void {
    const { onWhole, keepWholeBytes = 0 } = this.options;
    if (!onWhole || this.wholeReported || this.size > keepWholeBytes) return;
    if (this.cache.size < this.blockCount) return;
    this.wholeReported = true;
    const whole = new Uint8Array(this.size);
    for (const [index, block] of this.cache) whole.set(block, index * BLOCK_BYTES);
    onWhole(whole);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
