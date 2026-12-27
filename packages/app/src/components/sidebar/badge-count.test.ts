import { assert as assertProperty, integer, property } from "fast-check";
import { expect, it } from "vitest";
import { badgeCountText } from "./badge-count";

it("rule: answering one chat changes the number on Needs you, up to 99 chats", () => {
  assertProperty(
    property(integer({ min: 1, max: 99 }), (count) => {
      expect(badgeCountText(count)).toBe(String(count));
      expect(badgeCountText(count - 1)).not.toBe(badgeCountText(count));
    }),
  );
});

it("says 99+ past two digits", () => {
  expect([9, 10, 99, 100, 1200].map(badgeCountText)).toEqual(["9", "10", "99", "99+", "99+"]);
});
