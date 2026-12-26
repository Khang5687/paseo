// Times as the owner reads and picks them, on his device's clock.
import type { JobTerms } from "../shared/approval";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MORNING = 8 * 60;
const EVENING = 20 * 60;

/** "08:00". */
export function timeOf(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** The start of a day, `ahead` days from the one `now` is in. */
export function dayAhead(now: number, ahead: number): number {
  const date = new Date(now);
  date.setDate(date.getDate() + ahead);
  return date.setHours(0, 0, 0, 0);
}

/** `minutes` after midnight on that day, also on a day when the clock changes. */
export function atMinutes(day: number, minutes: number): number {
  return new Date(day).setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
}

/** "Today", "Tomorrow", "Mon 4 Jan". */
export function dayName(at: number, now: number): string {
  const date = new Date(at);
  for (const [ahead, name] of ["Today", "Tomorrow"].entries()) {
    if (date.toDateString() === new Date(dayAhead(now, ahead)).toDateString()) return name;
  }
  return `${DAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

/** In a sentence, after "goes out": "at 14:20", "tomorrow 08:00", "Mon 4 Jan 08:00". */
export function whenText(at: number, now: number): string {
  const day = dayName(at, now);
  if (day === "Today") return `at ${timeOf(at)}`;
  return `${day === "Tomorrow" ? "tomorrow" : day} ${timeOf(at)}`;
}

/** "8", "830", "0830", "8:30", "08.30" as minutes after midnight. Null while it is no time. */
export function readTime(typed: string): number | null {
  const found = /^\s*(\d{1,2})(?:\s*[:.h]?\s*(\d{2}))?\s*$/.exec(typed);
  if (!found) return null;
  const [hours, minutes] = [Number(found[1]), Number(found[2] ?? 0)];
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/** The times he picks most, each once and none that is over. */
export function quickTimes(now: number): { label: string; at: number }[] {
  const toMonday = (8 - new Date(now).getDay()) % 7 || 7;
  const times = [
    // On the next five minutes, so it reads as a time.
    { label: "In 1 hour", at: Math.ceil((now + HOUR) / (5 * MINUTE)) * 5 * MINUTE },
    { label: `Tonight ${timeOf(atMinutes(dayAhead(now, 0), EVENING))}`, at: atMinutes(dayAhead(now, 0), EVENING) },
    { label: `Tomorrow ${timeOf(atMinutes(dayAhead(now, 1), MORNING))}`, at: atMinutes(dayAhead(now, 1), MORNING) },
    { label: `Monday ${timeOf(atMinutes(dayAhead(now, 1), MORNING))}`, at: atMinutes(dayAhead(now, toMonday), MORNING) },
  ];
  return times.filter(({ at }, index) => at > now && times.findIndex((other) => other.at === at) === index);
}

/** "10 min", "1 h", "3 days". */
export function spanText(ms: number): string {
  if (ms < HOUR || ms % HOUR !== 0) return `${Math.round(ms / MINUTE)} min`;
  const hours = ms / HOUR;
  return hours > 24 && hours % 24 === 0 ? `${hours / 24} days` : `${hours} h`;
}

/** "9:41", or "1:09:41" past an hour. */
export function countdownText(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** "10 min after the job, not at night.", to stand after "Goes out" or "With your yes:". */
export function waitText({ waitMs, anyHour }: Pick<JobTerms, "waitMs" | "anyHour">, suggested: number | null): string {
  const wait = waitMs === 0 ? "at once when the job is done" : `${spanText(waitMs)} after the job`;
  const idea = suggested === waitMs ? " (the agent's idea)" : "";
  const less = suggested !== null && suggested < waitMs ? ` The agent asks for ${suggested === 0 ? "no wait" : spanText(suggested)}.` : "";
  return `${wait}${idea}${anyHour ? ", also at night" : ", not at night"}.${less}`;
}
