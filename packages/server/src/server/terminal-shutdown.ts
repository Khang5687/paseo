import type { DaemonTerminalManager } from "../terminal/worker-terminal-manager.js";

/** Lets the daemon go while its terminals run on for the next one, or closes them with it. */
export async function stopTerminals(
  terminals: Pick<DaemonTerminalManager, "detach" | "closeTerminals">,
  options: { keepTerminals: boolean },
): Promise<void> {
  if (options.keepTerminals) {
    // Owner moves are fire-and-forget; requests already sent get their answers first.
    // Each request has its own timeout, so this wait is bounded.
    await terminals.detach({ afterPendingRequests: true });
    return;
  }
  await terminals.closeTerminals();
}
