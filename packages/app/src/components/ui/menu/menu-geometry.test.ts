import { assert as assertProperty, integer, property } from "fast-check";
import { expect, it } from "vitest";
import { menuItemLineHeight } from "./menu-geometry";

it("rule: a menu line holds the whole letter at every text size, and the default stays 18", () => {
  assertProperty(
    property(integer({ min: 10, max: 40 }), (fontSize) => {
      // Letters with their hanging parts take about 1.2 times the size (23 px at 21).
      expect(menuItemLineHeight(fontSize)).toBeGreaterThanOrEqual(fontSize * 1.2);
    }),
  );
  expect(menuItemLineHeight(14)).toBe(18);
});
