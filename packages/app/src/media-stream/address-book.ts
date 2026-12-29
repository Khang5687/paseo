import type { MediaFile } from "./answer";

/** Finds a file of one address by name, so an address can hold a list and its pieces. */
export type FindMediaFile = (name: string) => MediaFile | null | Promise<MediaFile | null>;

export interface MediaAddress {
  /** Ends in a slash; the file's name goes behind it. */
  base: string;
  close(): void;
}

/**
 * The open addresses of this app. The key is 128 random bits, and knowing it is what opens a file,
 * so it goes to the player and nowhere else: never log a URL or a path that holds one.
 */
export class MediaAddressBook {
  private readonly open = new Map<string, FindMediaFile>();

  get size(): number {
    return this.open.size;
  }

  add(find: FindMediaFile): string {
    const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    this.open.set(key, find);
    return key;
  }

  remove(key: string): void {
    this.open.delete(key);
  }

  /** The file at `<key>/<name>`; null for a wrong or closed key, or an unknown name. */
  async find(path: string): Promise<MediaFile | null> {
    const slash = path.indexOf("/");
    if (slash < 0) return null;
    return (await this.open.get(path.slice(0, slash))?.(path.slice(slash + 1))) ?? null;
  }
}
