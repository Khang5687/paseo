/** Longer than an alert and the client's word that the user left take to cross on their way. */
const CROSSING_MS = 2_000;

export interface UnconfirmedAlert {
  /** The user had the chat open there, so nothing alerted him: a moment later he has seen it. */
  watched: boolean;
  push: () => Promise<void>;
}

/**
 * Alerts that were not pushed because the user has the app open on a phone. The daemon hears late
 * that he left it, or that the connection is dead, so each alert waits for the phone's next word:
 *
 * - "The app is away", or the connection ends: the push goes out after all. Only for a chat he was
 *   watching does "away" have to cross the alert; later he left after he saw it.
 * - "The app is open", sent after the alert: he has it, and the alert is settled.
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
      } else if (crossed || !alert.watched) void alert.push();
    }
  }

  gone(client: TClient): void {
    for (const alert of this.take(client)) void alert.push();
  }

  /** The daemon stops and hears no more words. What he was watching, he has seen. */
  async releaseAll(): Promise<void> {
    const alerts = [...this.waiting.values()].flat();
    this.waiting.clear();
    await Promise.all(alerts.filter((alert) => !alert.watched).map((alert) => alert.push()));
  }

  private take(client: TClient): Array<UnconfirmedAlert & { sentAt: number }> {
    const alerts = this.waiting.get(client) ?? [];
    this.waiting.delete(client);
    return alerts;
  }
}
