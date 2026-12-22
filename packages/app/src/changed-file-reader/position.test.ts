import { describe, expect, it } from "vitest";
import { resolveChangedFilePosition } from "./position";

const FILES = ["z.ts", "a/two.ts", "a/one.ts"].map((path) => ({
  path,
  isNew: false,
  isDeleted: false,
  additions: 1,
  deletions: 0,
}));

function position(path: string) {
  const { file, ...rest } = resolveChangedFilePosition(FILES, path);
  return { ...rest, path: file?.path ?? null };
}

describe("resolveChangedFilePosition", () => {
  it("steps through the files in the order the Changes tree lists them", () => {
    expect(position("a/one.ts")).toEqual({
      path: "a/one.ts",
      current: 1,
      total: 3,
      previousPath: null,
      nextPath: "a/two.ts",
    });
    expect(position("a/two.ts")).toMatchObject({
      current: 2,
      previousPath: "a/one.ts",
      nextPath: "z.ts",
    });
    expect(position("z.ts")).toMatchObject({
      current: 3,
      previousPath: "a/two.ts",
      nextPath: null,
    });
  });

  it("offers the first file once the open one has no changes left", () => {
    expect(position("committed.ts")).toEqual({
      path: null,
      current: null,
      total: 3,
      previousPath: null,
      nextPath: "a/one.ts",
    });
  });
});
