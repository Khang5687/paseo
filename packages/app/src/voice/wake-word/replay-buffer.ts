// While voice sleeps, captured audio stays on the device: it goes into this buffer instead of
// to the daemon. A "Hey Jarvis" hit replays the tail of it (the words said right after the wake
// word, before the daemon was listening), so "Hey Jarvis, go to fitup" works in one breath.

const BYTES_PER_MS = 32; // PCM16 mono at 16 kHz

export interface ReplayBuffer {
  /** Keep a captured chunk; the oldest audio past the cap is dropped. */
  hold(chunk: Uint8Array): void;
  /** The last `ms` of held audio as one chunk (empty when nothing is held), then forget it all. */
  take(ms: number): Uint8Array;
  clear(): void;
  heldMs(): number;
}

export function createReplayBuffer(capMs: number): ReplayBuffer {
  const capBytes = Math.round(capMs * BYTES_PER_MS);
  const chunks: Uint8Array[] = [];
  let heldBytes = 0;

  function trim(): void {
    while (heldBytes > capBytes && chunks.length > 0) {
      const extra = heldBytes - capBytes;
      const head = chunks[0];
      if (head.byteLength <= extra) {
        chunks.shift();
        heldBytes -= head.byteLength;
      } else {
        // Keep sample alignment: drop an even number of bytes.
        const drop = extra + (extra % 2);
        chunks[0] = head.subarray(drop);
        heldBytes -= drop;
      }
    }
  }

  return {
    hold(chunk) {
      if (chunk.byteLength === 0) return;
      // The capture may reuse its buffer, so keep a copy.
      chunks.push(chunk.slice());
      heldBytes += chunk.byteLength;
      trim();
    },
    take(ms) {
      const wanted = Math.min(heldBytes, Math.max(0, Math.round(ms * BYTES_PER_MS)));
      const length = wanted - (wanted % 2);
      const out = new Uint8Array(length);
      let skip = heldBytes - length;
      let offset = 0;
      for (const chunk of chunks) {
        if (skip >= chunk.byteLength) {
          skip -= chunk.byteLength;
          continue;
        }
        const part = chunk.subarray(skip);
        skip = 0;
        out.set(part, offset);
        offset += part.byteLength;
      }
      chunks.length = 0;
      heldBytes = 0;
      return out;
    },
    clear() {
      chunks.length = 0;
      heldBytes = 0;
    },
    heldMs() {
      return heldBytes / BYTES_PER_MS;
    },
  };
}
