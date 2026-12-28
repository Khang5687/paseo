/** Longer than an alert and the client's answer to it are on their way at the same time. */
const CROSSING_MS = 2_000;

interface UnconfirmedAlert {
  sentAt: number;
  push: () => void;
}

/**
 * Alerts that went to a phone with its app open instead of out as a push. The app shows them in its
 * lists, but only while it is really open: the user may have left it, or its connection may be
 * gone, and the daemon hears so a moment later. Then the push goes out after all. The next sign of
 * the open app settles its alerts.
 */
export class UnconfirmedAlerts<TClient extends object> {
  private readonly alerts = new Map<TClient, UnconfirmedAlert[]>();

  constructor(private readonly clock: () => number = Date.now) {}

  add(client: TClient, push: () => void): void {
    this.alerts.set(client, [...(this.alerts.get(client) ?? []), { sentAt: this.clock(), push }]);
  }

  heardFrom(client: TClient, canReachUser: boolean): void {
    if (!canReachUser) {
      this.gone(client);
      return;
    }
    const heardAt = this.clock();
    const open = this.alerts.get(client)?.filter((alert) => heardAt - alert.sentAt < CROSSING_MS);
    if (open?.length) this.alerts.set(client, open);
    else this.alerts.delete(client);
  }

  gone(client: TClient): void {
    const alerts = this.alerts.get(client) ?? [];
    this.alerts.delete(client);
    for (const alert of alerts) alert.push();
  }

  clear(): void {
    this.alerts.clear();
  }
}
