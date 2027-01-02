/** Warm from 19:00 to 07:00 on the device's own clock. */
const WARM_FROM_HOUR = 19;
const WARM_UNTIL_HOUR = 7;

export function isWarmHour(now: Date): boolean {
  const hour = now.getHours();
  return hour >= WARM_FROM_HOUR || hour < WARM_UNTIL_HOUR;
}

/** Milliseconds until the tint next comes or goes, at least 1. */
export function msUntilWarmChange(now: Date): number {
  const next = new Date(now);
  // Set as a wall-clock time, so a night with a clock change still ends at 07:00.
  if (now.getHours() >= WARM_FROM_HOUR) next.setDate(now.getDate() + 1);
  next.setHours(isWarmHour(now) ? WARM_UNTIL_HOUR : WARM_FROM_HOUR, 0, 0, 0);
  return Math.max(1, next.getTime() - now.getTime());
}
