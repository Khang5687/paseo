import { randomUUID } from "node:crypto";

/** Someone who closes the lid or locks the screen just as an alert comes has not seen it. */
export const SCREEN_CHECK_DELAY_MS = 2_000;
/** A desktop app that is awake answers in well under a second. */
export const SCREEN_CHECK_TIMEOUT_MS = 5_000;

interface ScreenCheck<TClient> {
  client: TClient;
  timer: ReturnType<typeof setTimeout>;
  push: () => Promise<void>;
}

/**
 * Alerts that were not pushed because a desktop app has them. Whether the user can see that
 * computer is asked once for each alert. The push goes out when its screen is locked, or when no
 * answer comes: the computer sleeps, or the connection is dead.
 */
export class ScreenChecks<TClient extends object> {
  private readonly waiting = new Map<string, ScreenCheck<TClient>>();

  constructor(private readonly ask: (client: TClient, requestId: string) => void) {}

  add(client: TClient, push: () => Promise<void>): void {
    const requestId = randomUUID();
    const check: ScreenCheck<TClient> = {
      client,
      push,
      timer: setTimeout(() => {
        check.timer = setTimeout(() => {
          this.waiting.delete(requestId);
          void push();
        }, SCREEN_CHECK_TIMEOUT_MS);
        this.ask(client, requestId);
      }, SCREEN_CHECK_DELAY_MS),
    };
    this.waiting.set(requestId, check);
  }

  answer(client: TClient, requestId: string, locked: boolean): void {
    const check = this.waiting.get(requestId);
    if (check?.client !== client) return;
    clearTimeout(check.timer);
    this.waiting.delete(requestId);
    if (locked) void check.push();
  }

  /** The daemon stops and hears no more answers. */
  async releaseAll(): Promise<void> {
    const checks = [...this.waiting.values()];
    this.waiting.clear();
    for (const { timer } of checks) clearTimeout(timer);
    await Promise.all(checks.map(({ push }) => push()));
  }
}
