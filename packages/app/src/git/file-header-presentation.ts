const compactFormatter = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export const DIFF_FILE_HEADER_HEIGHT = 30;
export const DIFF_FILE_HEADER_CONTENT_HEIGHT = 28;
export const DIFF_FILE_HEADER_LEFT = 12;
export const DIFF_FILE_HEADER_RIGHT = 8;
export const DIFF_FILE_HEADER_ICON_SIZE = 14;
export const DIFF_FILE_HEADER_TEXT_GAP = 4;

/** The part of a row its folder keeps when the file name is too long for both. */
const DIRECTORY_SHARE = 0.25;

/** The name gets the room it needs, except for a part kept so the folder never leaves the row. */
export function allocateDiffHeaderTextWidths(input: {
  available: number;
  nameWidth: number;
  directoryWidth: number;
}): { name: number; directory: number } {
  const available = Math.max(0, input.available);
  const nameWidth = Math.max(0, input.nameWidth);
  const directoryWidth = Math.max(0, input.directoryWidth);
  if (directoryWidth === 0) return { name: Math.min(nameWidth, available), directory: 0 };
  const shared = Math.max(0, available - DIFF_FILE_HEADER_TEXT_GAP);
  const name = Math.min(nameWidth, shared - Math.min(directoryWidth, shared * DIRECTORY_SHARE));
  return { name, directory: Math.min(directoryWidth, shared - name) };
}

export function formatDiffCount(value: number): string {
  return compactFormatter.format(value).toLowerCase();
}

export function fileNameForPath(path: string): string {
  return path.split("/").pop() ?? path;
}

export function directorySuffix(path: string): string {
  return path.includes("/") ? ` ${path.slice(0, path.lastIndexOf("/"))}` : "";
}

export function diffFileChangeKind(file: {
  isNew: boolean;
  isDeleted: boolean;
}): "added" | "deleted" | "modified" {
  if (file.isNew) return "added";
  if (file.isDeleted) return "deleted";
  return "modified";
}
