import type { JobTerms } from "../shared/approval";

/** No message leaves by itself after a job between these hours, on the host's clock (Q681). */
const NIGHT_FROM = 22;
const NIGHT_TO = 7;

/** The time itself, or the next morning when it falls in the night. */
export function outOfTheNight(at: number): number {
  const date = new Date(at);
  const hour = date.getHours();
  if (hour >= NIGHT_TO && hour < NIGHT_FROM) return at;
  if (hour >= NIGHT_FROM) date.setDate(date.getDate() + 1);
  return date.setHours(NIGHT_TO, 0, 0, 0);
}

/** When a finished message goes out, from the moment he was told. */
export function dueAfter(told: number, { waitMs, anyHour }: Pick<JobTerms, "waitMs" | "anyHour">): number {
  return anyHour ? told + waitMs : outOfTheNight(told + waitMs);
}

/** "14:10" today, "27 Dec 14:10" any other day. */
export function clockOf(at: number, now: number): string {
  const date = new Date(at);
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (date.toDateString() === new Date(now).toDateString()) return time;
  return `${date.getDate()} ${date.toLocaleString("en-GB", { month: "short" })} ${time}`;
}
