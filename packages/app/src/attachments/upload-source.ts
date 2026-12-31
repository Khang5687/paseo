import type { FileUploadSource } from "@getpaseo/client/internal/daemon-client";

export type { FileUploadSource };

const READ_BLOCK_BYTES = 1024 * 1024;

export function uploadSourceFromBytes(bytes: Uint8Array): FileUploadSource {
  return {
    size: bytes.byteLength,
    read: async (offset, length) => bytes.subarray(offset, offset + length),
  };
}

/** A browser `File` or `Blob`, read one slice at a time. */
export function uploadSourceFromBlob(blob: Blob): FileUploadSource {
  return {
    size: blob.size,
    read: async (offset, length) =>
      new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
  };
}

/** The whole file, for callers that need every byte at once (small files only). */
export async function readUploadSourceBytes(source: FileUploadSource): Promise<Uint8Array> {
  const bytes = new Uint8Array(source.size);
  for (let offset = 0; offset < source.size; offset += READ_BLOCK_BYTES) {
    const length = Math.min(READ_BLOCK_BYTES, source.size - offset);
    bytes.set(await source.read(offset, length), offset);
  }
  return bytes;
}
