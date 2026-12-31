let behind = false;
const listeners = new Set<() => void>();

/**
 * Another Mac app is in front of the desktop app, which may still be in sight. False on every other
 * platform. The running indicators then stand still, and words show five times a second; see
 * docs/running-indicators.md.
 */
export function isAppBehind(): boolean {
  return behind;
}

export function setAppBehind(next: boolean): void {
  if (next === behind) return;
  behind = next;
  for (const listener of listeners) listener();
}

export function subscribeToAppBehind(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
