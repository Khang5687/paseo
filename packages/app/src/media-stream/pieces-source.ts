import { openMediaAddress } from "./address";
import { PIECE_LIST_NAME, servePieces, type CopyPieces } from "./copy-pieces";

/** What a player takes: an address, and in browsers the pieces themselves behind it. */
export interface PiecesSource {
  url: string;
  pieces?: CopyPieces;
  close(): void;
}

/** The system's player reads the list and its pieces from an address on the phone. */
export async function openPiecesSource(pieces: CopyPieces): Promise<PiecesSource> {
  const { base, close } = await openMediaAddress(servePieces(pieces));
  return { url: `${base}${PIECE_LIST_NAME}`, close };
}
