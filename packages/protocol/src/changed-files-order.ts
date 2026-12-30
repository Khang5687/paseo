/**
 * The order of the Changes list. The app draws its tree with `compareTreeSiblings`; the host sends
 * file bodies with `compareTreePaths`, so the file on top of the screen is the first to arrive.
 */
export interface TreeSibling {
  kind: "dir" | "file";
  name: string;
}

/** Directories before files within a level. Plain ASCII: the order must not shift with the locale. */
export function compareTreeSiblings(left: TreeSibling, right: TreeSibling): number {
  if (left.kind !== right.kind) return left.kind === "dir" ? -1 : 1;
  if (left.name === right.name) return 0;
  return left.name < right.name ? -1 : 1;
}

/** Ranks two file paths the way a depth-first walk of the sorted tree meets them. */
export function compareTreePaths(leftPath: string, rightPath: string): number {
  const left = leftPath.split("/");
  const right = rightPath.split("/");
  let level = 0;
  while (level < left.length - 1 && level < right.length - 1 && left[level] === right[level]) {
    level++;
  }
  return compareTreeSiblings(siblingAt(left, level), siblingAt(right, level));
}

function siblingAt(names: string[], level: number): TreeSibling {
  return { kind: level < names.length - 1 ? "dir" : "file", name: names[level] };
}
