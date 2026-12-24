import { assert as assertProperty, integer, property } from "fast-check";
import { describe, expect, it } from "vitest";
import { allocateDiffHeaderTextWidths } from "./file-header-presentation";

it("rule: a file in a folder always shows part of its folder, however long its name is", () => {
  assertProperty(
    property(
      integer({ min: 40, max: 1000 }),
      integer({ min: 1, max: 3000 }),
      integer({ min: 1, max: 3000 }),
      (available, nameWidth, directoryWidth) => {
        const { name, directory } = allocateDiffHeaderTextWidths({
          available,
          nameWidth,
          directoryWidth,
        });
        expect(directory).toBeGreaterThanOrEqual(Math.min(directoryWidth, available / 5));
        expect(name).toBeGreaterThanOrEqual(Math.min(nameWidth, available / 2));
        expect(name + directory).toBeLessThanOrEqual(available);
      },
    ),
  );
});

describe("diff file header text allocation", () => {
  it("gives the filename its full width before truncating the directory", () => {
    expect(
      allocateDiffHeaderTextWidths({ available: 120, nameWidth: 80, directoryWidth: 100 }),
    ).toEqual({ name: 80, directory: 36 });
  });

  it("cuts the filename short before the folder is gone", () => {
    expect(
      allocateDiffHeaderTextWidths({ available: 60, nameWidth: 80, directoryWidth: 100 }),
    ).toEqual({ name: 42, directory: 14 });
  });

  it("gives the whole row to a file outside every folder", () => {
    expect(
      allocateDiffHeaderTextWidths({ available: 60, nameWidth: 80, directoryWidth: 0 }),
    ).toEqual({ name: 60, directory: 0 });
  });
});
