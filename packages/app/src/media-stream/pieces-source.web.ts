import type { CopyPieces } from "./copy-pieces";

export interface PiecesSource {
  url: string;
  pieces?: CopyPieces;
  close(): void;
}

let opened = 0;

/**
 * Chrome plays no list of pieces that comes from a service worker, so here hls.js takes the pieces
 * from the page (`media-player/attach-pieces.web.ts`). The address only tells one source from another.
 */
export async function openPiecesSource(pieces: CopyPieces): Promise<PiecesSource> {
  opened += 1;
  return { url: `paseo-pieces:${opened}`, pieces, close() {} };
}
