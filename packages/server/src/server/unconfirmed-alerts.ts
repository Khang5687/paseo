/** Longer than an alert and the client's word that the user left take to cross on their way. */
const CROSSING_MS = 2_000;

export interface UnconfirmedAlert {
  /**
   * He had it before his eyes: he watched the chat there, or the computer showed a notification.
   * Unless he left at that very moment, he has seen it.
   */
  shown: boolean;
  push: () => Promise<void>;
}

/**
 * Alerts that were not pushed because the user is at a client. The daemon hears late that he left
 * it, or that the connection is dead, so each alert waits for the client's next word:
 *
 * - He is away (a phone's app is not open, a computer's screen is off), or the connection ends: the
 *   push goes out after all. An alert that was shown needs "away" to cross it, or a connection that
 *   did not close in order; else he left after he saw it.
 * - He is there, said after the alert: he has it, and the alert is settled.
 */
export class UnconfirmedAlerts<TClient extends object> {
  private readonly waiting = new Map<TClient, Array<UnconfirmedAlert & { sentAt: number }>>();

  constructor(private readonly clock: () => number = Date.now) {}

  add(client: TClient, alert: UnconfirmedAlert): void {
    const waiting = this.waiting.get(client) ?? [];
    this.waiting.set(client, [...waiting, { ...alert, sentAt: this.clock() }]);
  }

  heardFrom(client: TClient, canReachUser: boolean): void {
    const now = this.clock();
    for (const alert of this.take(client)) {
      const crossed = now - alert.sentAt < CROSSING_MS;
      if (canReachUser) {
        if (crossed) this.waiting.set(client, [...(this.waiting.get(client) ?? []), alert]);
      } else if (crossed || !alert.shown) void alert.push();
    }
  }

  gone(client: TClient, closedInOrder = false): void {
    for (const alert of this.take(client)) {
      if (!closedInOrder || !alert.shown) void alert.push();
    }
  }

  /** The daemon stops and hears no more words. What was shown, he has seen. */
  async releaseAll(): Promise<void> {
    const alerts = [...this.waiting.values()].flat();
    this.waiting.clear();
    await Promise.all(alerts.filter((alert) => !alert.shown).map((alert) => alert.push()));
  }

  private take(client: TClient): Array<UnconfirmedAlert & { sentAt: number }> {
    const alerts = this.waiting.get(client) ?? [];
    this.waiting.delete(client);
    return alerts;
  }
}
