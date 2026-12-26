import { describe, expect, it } from "vitest";
import {
  locateRowAt,
  resolveStickyFileHeader,
  stickyHeadersEqual,
  type RowWindowGeometry,
} from "./row-window";
import { RowWindowModel } from "./row-window-model";

const GEOMETRY: RowWindowGeometry = {
  headerHeight: 30,
  bodyBorderHeight: 1,
  files: [
    // file 0: top = 0, height = 30 + 1 + 200 = 231, bottom = 231
    [100, 100],
    // file 1 (collapsed): top = 231, height = 30, bottom = 261
    [],
    // file 2: top = 261, height = 30 + 1 + 300 = 331, bottom = 592
    [150, 150],
  ],
};

describe("resolveStickyFileHeader", () => {
  it("returns null at the top of the document and when scrolled onto a file header boundary", () => {
    expect(resolveStickyFileHeader(GEOMETRY, 0)).toBeNull();
    expect(resolveStickyFileHeader(GEOMETRY, -10)).toBeNull();
    expect(resolveStickyFileHeader(GEOMETRY, 261)).toBeNull();
  });

  it("pins the scrolled expanded file at offsetY 0 until the next file pushes it out", () => {
    expect(resolveStickyFileHeader(GEOMETRY, 1)).toEqual({ fileIndex: 0, offsetY: 0 });
    expect(resolveStickyFileHeader(GEOMETRY, 201)).toEqual({ fileIndex: 0, offsetY: 0 });
    expect(resolveStickyFileHeader(GEOMETRY, 211)).toEqual({ fileIndex: 0, offsetY: -10 });
    expect(resolveStickyFileHeader(GEOMETRY, 230)).toEqual({ fileIndex: 0, offsetY: -29 });
  });

  it("skips collapsed files and pins the next expanded file once scrolled past its header", () => {
    expect(resolveStickyFileHeader(GEOMETRY, 231)).toBeNull();
    expect(resolveStickyFileHeader(GEOMETRY, 245)).toBeNull();
    expect(resolveStickyFileHeader(GEOMETRY, 262)).toEqual({ fileIndex: 2, offsetY: 0 });
    expect(resolveStickyFileHeader(GEOMETRY, 572)).toEqual({ fileIndex: 2, offsetY: -10 });
    expect(resolveStickyFileHeader(GEOMETRY, 600)).toBeNull();
  });

  it("treats sub-pixel offsetY changes on the same file as equal", () => {
    expect(stickyHeadersEqual(null, null)).toBe(true);
    expect(stickyHeadersEqual({ fileIndex: 0, offsetY: 0 }, null)).toBe(false);
    expect(
      stickyHeadersEqual({ fileIndex: 0, offsetY: -10.1 }, { fileIndex: 0, offsetY: -10.4 }),
    ).toBe(true);
    expect(stickyHeadersEqual({ fileIndex: 0, offsetY: -10 }, { fileIndex: 0, offsetY: -11 })).toBe(
      false,
    );
    expect(stickyHeadersEqual({ fileIndex: 0, offsetY: 0 }, { fileIndex: 1, offsetY: 0 })).toBe(
      false,
    );
  });

  it("derives anchor and sticky header together in locateRowAt", () => {
    expect(locateRowAt(GEOMETRY, 50)).toEqual({
      anchor: { fileIndex: 0, rowIndex: 0, into: 19 },
      sticky: { fileIndex: 0, offsetY: 0 },
    });
    expect(locateRowAt(GEOMETRY, 211)).toEqual({
      anchor: { fileIndex: 0, rowIndex: 1, into: 80 },
      sticky: { fileIndex: 0, offsetY: -10 },
    });
  });

  it("queues focusFile until scrollReady and emits a single scroll command using measured geometry", () => {
    const model = new RowWindowModel();
    const files = [
      {
        path: "a.ts",
        rows: [
          { key: {}, estimatedHeight: 100 },
          { key: {}, estimatedHeight: 100 },
        ],
      },
      { path: "b.ts", rows: [] },
      {
        path: "c.ts",
        rows: [
          { key: {}, estimatedHeight: 150 },
          { key: {}, estimatedHeight: 150 },
        ],
      },
    ];
    expect(model.commit(files, GEOMETRY, false)).toEqual({ kind: "sticky", sticky: null });
    expect(model.focusFile("c.ts")).toEqual({ kind: "queued" });

    // Measured geometry grows file 0 before scrollReady turns true; the single scroll command uses it.
    const measuredGeometry: RowWindowGeometry = {
      ...GEOMETRY,
      files: [[140, 140], [], [150, 150]],
    };
    expect(model.commit(files, measuredGeometry, true)).toEqual({
      kind: "scroll",
      update: {
        offset: 341,
        position: { path: "c.ts", rowIndex: -1, into: 0 },
        sticky: null,
      },
    });
    expect(model.setScrollReady(true)).toBeNull();
    expect(model.focusFile("a.ts")).toEqual({
      kind: "scroll",
      update: {
        offset: 0,
        position: { path: "a.ts", rowIndex: -1, into: 0 },
        sticky: null,
      },
    });
  });

  it("holds a saved line until every file has arrived, and drops it once the reader scrolls", () => {
    const arriving = [{ path: "a.ts", rows: [{ key: {}, estimatedHeight: 200 }] }];
    const arrived = [
      {
        path: "a.ts",
        rows: [
          { key: {}, estimatedHeight: 100 },
          { key: {}, estimatedHeight: 100 },
        ],
      },
    ];
    const frame = { headerHeight: GEOMETRY.headerHeight, bodyBorderHeight: 1 };
    const waiting: RowWindowGeometry = { ...frame, files: [[200]] };
    const settled: RowWindowGeometry = { ...frame, files: [[100, 100]] };
    const saved = {
      verticalOffset: 150,
      verticalPosition: { path: "a.ts", rowIndex: 1, into: 5 },
      horizontalOffsets: {},
    };
    const restored = {
      kind: "scroll",
      update: { position: { path: "a.ts", rowIndex: 1, into: 5 } },
    };

    const model = new RowWindowModel(saved, true);
    expect(model.commit(arriving, waiting, true, true)).toEqual({ kind: "sticky", sticky: null });
    model.scrolled(0);
    expect(model.commit(arrived, settled, true, false)).toMatchObject(restored);

    const read = new RowWindowModel(saved, true);
    read.commit(arriving, waiting, true, true);
    read.scrolled(40);
    expect(read.commit(arrived, settled, true, false).kind).toBe("sticky");
  });

  it("keeps a focused file in place while files above it arrive", () => {
    const rows = (height: number) => [{ key: {}, estimatedHeight: height }];
    const files = (height: number) => [
      { path: "a.ts", rows: rows(height) },
      { path: "b.ts", rows: rows(100) },
    ];
    const geometry = (height: number): RowWindowGeometry => ({
      headerHeight: 30,
      bodyBorderHeight: 1,
      files: [[height], [100]],
    });
    const model = new RowWindowModel(undefined, true);
    model.commit(files(200), geometry(200), true, true);
    expect(model.focusFile("b.ts")).toMatchObject({ kind: "scroll", update: { offset: 231 } });
    // The scroll view reports that jump back, which is not the reader scrolling.
    model.scrolled(231);
    expect(model.commit(files(500), geometry(500), true, false)).toMatchObject({
      kind: "scroll",
      update: { offset: 531 },
    });
    expect(model.setScrollReady(true)).toBeNull();
  });
});
