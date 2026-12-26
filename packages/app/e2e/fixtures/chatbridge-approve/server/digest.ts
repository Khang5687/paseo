import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";

/** One file as a sender is about to send it: the name the chat shows and the SHA-256 of its bytes. */
export interface FileMark {
  name: string;
  sha256: string;
}

export interface SendBinding {
  platform: string;
  chatId: string;
  text: string;
  images: readonly FileMark[];
  files: readonly FileMark[];
}

/** Length prefixes keep field boundaries unambiguous. */
export function hashParts(parts: readonly string[]): string {
  const h = createHash("sha256");
  for (const p of parts) h.update(`${Buffer.byteLength(p, "utf8")}:${p}`, "utf8");
  return h.digest("hex");
}

const marks = (list: readonly FileMark[]): string[] => [String(list.length), ...list.flatMap((f) => [f.name, f.sha256])];

/** Fingerprint of what a Send tap covers. The senders report what they are about to send; it must match. */
export function digestOf(b: SendBinding): string {
  return hashParts([b.platform, b.chatId, b.text, ...marks(b.images), ...marks(b.files)]);
}

/** Hashes in pieces, so a 100 MB file does not sit in the daemon's memory. */
export function hashFile(path: string): string {
  const h = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (let n = readSync(fd, buf); n > 0; n = readSync(fd, buf)) h.update(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return h.digest("hex");
}
