import assert from "node:assert/strict";
import { it } from "node:test";
import { atMinutes, countdownText, dayAhead, quickTimes, readTime, spanText, timeOf, whenText } from "./times";

const at = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute).getTime();
const HOUR = 3600_000;

it("reads a time the ways a phone keyboard types it, and nothing else", () => {
  const good = { "8": 480, "08": 480, "830": 510, "0830": 510, "8:30": 510, "08.30": 510, " 23:59 ": 1439, "0": 0 };
  for (const [typed, minutes] of Object.entries(good)) assert.equal(readTime(typed), minutes, typed);
  for (const typed of ["", "24", "2400", "8:60", "8:3", "08305", "-1", "x", "1e3"]) assert.equal(readTime(typed), null, typed);
});

it("offers no time that is over, and none twice", () => {
  const labels = (now: number) => quickTimes(now).map(({ label }) => label);
  assert.deepEqual(labels(at(13, 10, 2)), ["In 1 hour", "Tonight 20:00", "Tomorrow 08:00", "Monday 08:00"]); // a Wednesday
  assert.deepEqual(labels(at(13, 21)), ["In 1 hour", "Tomorrow 08:00", "Monday 08:00"]);
  assert.deepEqual(labels(at(17, 12)), ["In 1 hour", "Tonight 20:00", "Tomorrow 08:00"]); // Sunday: Monday is tomorrow
  assert.equal(quickTimes(at(18, 9)).at(-1)?.at, at(25, 8)); // on a Monday it is the next one
  assert.equal(timeOf(quickTimes(at(13, 10, 2))[0].at), "11:05");
});

it("says when in words", () => {
  const now = at(13, 23, 30);
  assert.equal(whenText(at(13, 23, 50), now), "at 23:50");
  assert.equal(whenText(at(14, 0, 10), now), "tomorrow 00:10");
  assert.equal(whenText(at(18, 8), now), "Mon 18 Jan 08:00");
  assert.equal(atMinutes(dayAhead(now, 19), 510), new Date(2027, 1, 1, 8, 30).getTime());
});

it("says how long in words", () => {
  assert.deepEqual([10 * 60_000, HOUR, 90 * 60_000, 24 * HOUR, 72 * HOUR].map(spanText), ["10 min", "1 h", "90 min", "24 h", "3 days"]);
  assert.deepEqual([581_000, 580_001, 0, -5, HOUR + 5000].map(countdownText), ["9:41", "9:41", "0:00", "0:00", "1:00:05"]);
});
