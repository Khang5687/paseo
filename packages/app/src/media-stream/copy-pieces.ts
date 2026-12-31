import type { FindMediaFile } from "./address-book";
import type { MediaFile } from "./answer";
import { BLOCK_BYTES, type LinkPace } from "./link-pace";
import { readFromHost, type HostReadOptions } from "./retry";

/** The host cuts every small copy into pieces this long. */
export const PIECE_SECONDS = 2;
export const PIECE_LIST_NAME = "copy.m3u8";
/** The one a player asks for next is on its way while it still reads the one before. */
const PIECES_KEPT = 4;

/** The host's small copy of a video: pieces it makes when they are asked for. */
export interface CopyPieces {
  durationSeconds: number;
  readPiece(index: number): Promise<Uint8Array>;
}

export interface HostPiecesOptions extends HostReadOptions {
  durationSeconds: number;
  /** One part of a piece, shorter than `length` at the end of the piece. */
  readPart(piece: number, offset: number, length: number): Promise<Uint8Array>;
  /** The host gives no more pieces, for a reason that asking again does not change. */
  onRefused(): void;
  pace: LinkPace;
  now?: () => number;
}

/** Reads pieces in parts as small as the link needs, so chat messages do not wait behind one. */
export function readHostPieces(options: HostPiecesOptions): CopyPieces & { close(): void } {
  const { pace, readPart } = options;
  const now = options.now ?? Date.now;
  let closed = false;
  const read = async (piece: number, offset: number, length: number) => {
    const askedAt = now();
    const part = await readPart(piece, offset, length);
    // The first part also waited for the host to make the piece.
    if (offset > 0 && part.byteLength === length) {
      pace.arrived({ askedAt, arrivedAt: now(), bytes: length });
    }
    return part;
  };
  const readPiece = async (piece: number) => {
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const offset = size;
      const length = pace.pieceBlocks * BLOCK_BYTES;
      const part = await readFromHost(() => read(piece, offset, length), {
        ...options,
        isClosed: () => closed,
        onFailed: () => pace.lost(),
      });
      parts.push(part);
      size += part.byteLength;
      if (part.byteLength < length) return joinParts(parts, size);
      if (closed) throw new Error("The small copy is closed.");
    }
  };
  const ahead = readPiecesAhead(
    { durationSeconds: options.durationSeconds, readPiece },
    (error) => {
      if (!closed && !options.canRetry(error)) options.onRefused();
    },
  );
  return {
    ...ahead,
    close() {
      closed = true;
    },
  };
}

function joinParts(parts: Uint8Array[], size: number): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const whole = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    whole.set(part, offset);
    offset += part.byteLength;
  }
  return whole;
}

export function countPieces(durationSeconds: number): number {
  return Math.max(1, Math.ceil(durationSeconds / PIECE_SECONDS));
}

/** The whole list at once (HLS, RFC 8216), so a player can jump to a piece that is not made yet. */
export function formatPieceList(durationSeconds: number): string {
  const count = countPieces(durationSeconds);
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    `#EXT-X-TARGETDURATION:${PIECE_SECONDS}`,
    "#EXT-X-PLAYLIST-TYPE:VOD",
    "#EXT-X-INDEPENDENT-SEGMENTS",
  ];
  for (let index = 0; index < count; index += 1) {
    const seconds = Math.min(PIECE_SECONDS, durationSeconds - index * PIECE_SECONDS);
    lines.push(`#EXTINF:${seconds.toFixed(3)},`, `${index}.ts`);
  }
  return [...lines, "#EXT-X-ENDLIST", ""].join("\n");
}

/** Reads a piece once for every player request that wants it, and the next one ahead of time. */
function readPiecesAhead(
  { durationSeconds, readPiece }: CopyPieces,
  onFailed: (error: unknown) => void,
): CopyPieces {
  const count = countPieces(durationSeconds);
  const kept = new Map<number, Promise<Uint8Array>>();
  const unfinished = new Set<number>();
  let playerAt = 0;
  const read = (index: number): Promise<Uint8Array> => {
    const known = kept.get(index);
    if (known) return known;
    const piece = readPiece(index);
    kept.set(index, piece);
    unfinished.add(index);
    piece.then(
      () => kept.get(index) === piece && unfinished.delete(index),
      (error) => {
        if (kept.get(index) !== piece) return;
        kept.delete(index);
        unfinished.delete(index);
        onFailed(error);
      },
    );
    for (const oldest of kept.keys()) {
      if (kept.size <= PIECES_KEPT) break;
      kept.delete(oldest);
    }
    return piece;
  };
  return {
    durationSeconds,
    readPiece(index) {
      if (Math.abs(index - playerAt) > 1) {
        // The host drops what the player jumped away from, so a jump back asks anew.
        for (const left of unfinished) kept.delete(left);
        unfinished.clear();
      }
      playerAt = index;
      const piece = read(index);
      void piece.then(
        () => (index === playerAt && index + 1 < count ? read(index + 1) : undefined),
        () => undefined,
      );
      return piece;
    },
  };
}

/** The list and its pieces as the files of one media address, for a player that reads addresses. */
export function servePieces(pieces: CopyPieces): FindMediaFile {
  const list = new TextEncoder().encode(formatPieceList(pieces.durationSeconds));
  const count = countPieces(pieces.durationSeconds);
  return async (name) => {
    if (name === PIECE_LIST_NAME) return inMemory(list, "audio/mpegurl", "list");
    const index = Number(/^(\d+)\.ts$/.exec(name)?.[1] ?? NaN);
    if (!(index < count)) return null;
    return inMemory(await pieces.readPiece(index), "video/mp2t", name);
  };
}

function inMemory(bytes: Uint8Array, mimeType: string, version: string): MediaFile {
  return {
    size: bytes.byteLength,
    mimeType,
    version,
    async *stream(start, end) {
      yield bytes.subarray(start, end);
    },
  };
}
