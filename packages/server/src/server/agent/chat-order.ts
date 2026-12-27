/** Those already waiting go on after this long, so a stuck provider cannot hold a Stop. */
const HOLD_LIMIT_MS = 5_000;

/** The last request of each chat that later ones wait for. */
const tails = new Map<string, Promise<void>>();

export function requestsAhead(agentId: string): Promise<void> | undefined {
  return tails.get(agentId);
}

/**
 * Runs what is asked of one chat in the order it was asked, across clients. A message with a
 * picture is `slow`: its picture is worked on beside the daemon's own thread, and without this a
 * Stop or a model change sent after it would run before it. When nothing slow is ahead, a request
 * runs at once.
 *
 * After `letOthersPass`, new requests no longer wait for this one. Those that were waiting already
 * do, until it ends: a Stop finds nothing to stop before the turn has started.
 */
export async function inChatOrder<T>(
  agentId: string,
  action: (letOthersPass: () => void) => Promise<T>,
  { slow = false } = {},
): Promise<T> {
  const ahead = tails.get(agentId);
  if (!ahead && !slow) return action(() => {});

  let end!: () => void;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  let timer: NodeJS.Timeout | undefined;
  const letOthersPass = () => {
    if (tails.get(agentId) === ended) tails.delete(agentId);
    timer ??= setTimeout(end, HOLD_LIMIT_MS);
  };
  tails.set(agentId, ended);
  try {
    await ahead;
    if (!slow) letOthersPass();
    return await action(letOthersPass);
  } finally {
    letOthersPass();
    clearTimeout(timer);
    end();
  }
}
