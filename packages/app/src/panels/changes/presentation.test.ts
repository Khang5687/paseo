import { expect, it } from "vitest";
import { resolveChangesPresentation } from "./presentation";

it.each([
  [true, true, false, "combined"],
  [true, true, true, "combined"],
  [true, false, false, "combined"],
  [false, false, false, "combined"],
  [false, false, true, "combined"],
  [false, true, false, "tree"],
  [false, true, true, "combined"],
] as const)(
  "Changes compact=%s workspaceViews=%s inline=%s renders %s",
  (isCompact, opensSupportingViewsInWorkspace, inlineDiff, expected) => {
    const input = { isCompact, opensSupportingViewsInWorkspace, inlineDiff, readsBeside: false };
    expect(resolveChangesPresentation({ ...input, isTree: true })).toBe(expected);
    expect(resolveChangesPresentation({ ...input, isTree: false })).toBe("diff");
  },
);

it("leaves the diff out of a native strip whose files open beside the chat", () => {
  const input = {
    isTree: true,
    isCompact: false,
    opensSupportingViewsInWorkspace: false,
    readsBeside: true,
  };
  expect(resolveChangesPresentation({ ...input, inlineDiff: false })).toBe("tree");
  expect(resolveChangesPresentation({ ...input, inlineDiff: true })).toBe("combined");
});
