import type { CopyPieces } from "@/media-stream/copy-pieces";

/**
 * Where a file is in playing. The player writes it, and it outlives the player: a new address, a
 * lost connection or a switch to the saved copy goes on from here.
 */
export interface MediaMoment {
  readonly file: string | null;
  time: number;
  playing: boolean;
}

export interface MediaPlayerProps {
  /**
   * A URL the device plays from: an address on the device itself while the file streams from the
   * host, else blob: on web and file:// on native.
   */
  url: string;
  /** Browsers get a small copy as pieces; `url` then only names it. */
  pieces?: CopyPieces;
  moment: MediaMoment;
  kind: "video" | "audio";
  testID?: string;
  /** The device cannot play the file at `url`, e.g. an unsupported codec. */
  onError: (url: string) => void;
}
