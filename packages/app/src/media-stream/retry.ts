/** About half a minute in all: long enough for a phone to change networks. */
const RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 15000];

export interface HostReadOptions {
  /** Whether asking again can help: true for a lost connection, false when the host said no. */
  canRetry(error: unknown): boolean;
  wait?: (ms: number) => Promise<void>;
}

/** Reads from the host again after a lost connection, until it works or `isClosed`. */
export async function readFromHost<T>(
  read: () => Promise<T>,
  options: HostReadOptions & { isClosed(): boolean; onFailed(): void },
): Promise<T> {
  const wait = options.wait ?? sleep;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      options.onFailed();
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined || options.isClosed() || !options.canRetry(error)) throw error;
      await wait(delay);
      if (options.isClosed()) throw error;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
