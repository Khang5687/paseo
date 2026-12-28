export interface MediaPlayerProps {
  /**
   * A URL the device plays from: an address on the device itself while the file streams from the
   * host, else blob: on web and file:// on native. A new one goes on from the same moment.
   */
  url: string;
  kind: "video" | "audio";
  testID?: string;
  /** The device cannot play the file at `url`, e.g. an unsupported codec. */
  onError: (url: string) => void;
}
