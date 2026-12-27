import {
  array,
  assert as assertProperty,
  oneof,
  property,
  record,
  constant,
  nat,
} from "fast-check";
import { expect, test } from "vitest";
import { SendTapGuard } from "./send-tap-guard";

/** What a finger over the Send button does next, `after` some milliseconds. */
const step = record({
  after: oneof(nat(599), nat(5000)),
  does: oneof(constant("tap send"), constant("hold send"), constant("tap what is there now")),
  /** How long a hold lasts after its message was sent. */
  heldFor: oneof(nat(599), nat(5000)),
});

test("rule: a press that belongs to Send never stops the chat, and a later one always does", () => {
  assertProperty(
    property(array(step, { minLength: 1, maxLength: 12 }), (steps) => {
      let now = 0;
      let letGoOfSendAt = Number.NEGATIVE_INFINITY;
      const guard = new SendTapGuard(() => now);
      for (const { after, does, heldFor } of steps) {
        now += after;
        if (does === "tap send") {
          guard.sent();
          letGoOfSendAt = now;
        } else if (does === "hold send") {
          guard.sentWhileHeld();
          expect(guard.allowsPress()).toBe(false);
          now += heldFor;
          expect(guard.allowsPress()).toBe(false);
          guard.released();
          letGoOfSendAt = now;
          // The browser sends the click of the press right after the release.
          expect(guard.allowsPress()).toBe(false);
        } else {
          expect(guard.allowsPress()).toBe(now - letGoOfSendAt >= 600);
        }
      }
    }),
  );
});

test("a double tap 150 ms apart sends and does not stop", () => {
  let now = 1000;
  const guard = new SendTapGuard(() => now);
  guard.sent();
  now += 150;
  expect(guard.allowsPress()).toBe(false);
  now += 1000;
  expect(guard.allowsPress()).toBe(true);
});

test("a release that ends no long press of Send changes nothing", () => {
  const guard = new SendTapGuard(() => 0);
  guard.released();
  expect(guard.allowsPress()).toBe(true);
});

test("a tap meant for the list that covered the box presses neither Stop nor Send", () => {
  let now = 1000;
  const guard = new SendTapGuard(() => now);
  guard.coverLeft();
  now += 300;
  expect([guard.allowsPress(), guard.allowsSend()]).toEqual([false, false]);
  now += 300;
  expect([guard.allowsPress(), guard.allowsSend()]).toEqual([true, true]);

  // Send itself may be pressed again right after it sent.
  guard.sent();
  expect([guard.allowsPress(), guard.allowsSend()]).toEqual([false, true]);
});
