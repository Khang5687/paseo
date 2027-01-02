export interface RowHeights {
  /** Keeps a row's measured height, also once the list drops the row. */
  set(index: number, height: number): void;
  /** What a list's `getItemLayout` answers for a row. */
  layoutOf(index: number): { length: number; offset: number; index: number };
}

/** The height of every row in a list: the measured one, or `estimate` until the row is drawn. */
export function createRowHeights(estimate: number): RowHeights {
  const heights: number[] = [];
  // tops[i] is where row i starts. It holds only as many rows as are still right.
  const tops = [0];
  return {
    set(index, height) {
      if ((heights[index] ?? estimate) === height) return;
      heights[index] = height;
      tops.length = Math.min(tops.length, index + 1);
    },
    layoutOf(index) {
      for (let row = tops.length; row <= index; row += 1) {
        tops.push(tops[row - 1] + (heights[row - 1] ?? estimate));
      }
      return { length: heights[index] ?? estimate, offset: tops[index], index };
    },
  };
}
