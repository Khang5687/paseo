import { expect, it } from "vitest";
import { resolveChangesPresentation } from "./presentation";

it.each([
  [true, false, false, "combined"],
  [true, false, true, "combined"],
  [true, true, false, "combined"],
  [false, true, false, "combined"],
  [false, true, true, "combined"],
  [false, false, false, "tree"],
  [false, false, true, "combined"],
] as const)(
  "Changes compact=%s native=%s inline=%s renders %s",
  (isCompact, isNative, inlineDiff, expected) => {
    const input = { isCompact, isNative, inlineDiff, readsBeside: false };
    expect(resolveChangesPresentation({ ...input, isTree: true })).toBe(expected);
    expect(resolveChangesPresentation({ ...input, isTree: false })).toBe("diff");
  },
);

it("leaves the diff out of a native strip whose files open beside the chat", () => {
  const input = { isTree: true, isCompact: false, isNative: true, readsBeside: true };
  expect(resolveChangesPresentation({ ...input, inlineDiff: false })).toBe("tree");
  expect(resolveChangesPresentation({ ...input, inlineDiff: true })).toBe("combined");
});
