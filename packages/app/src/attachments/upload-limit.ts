const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** The sizes Settings offers for the largest file the app uploads to a host. */
export const FILE_UPLOAD_LIMIT_CHOICES = [
  50 * MIB,
  500 * MIB,
  1 * GIB,
  2 * GIB,
  5 * GIB,
  10 * GIB,
] as const;

export const DEFAULT_FILE_UPLOAD_LIMIT_BYTES = 500 * MIB;

export function isFileUploadLimitChoice(value: unknown): value is number {
  return FILE_UPLOAD_LIMIT_CHOICES.some((choice) => choice === value);
}

/** "500 MB", "1 GB": the label Settings and the too-large error show for a limit. */
export function formatFileUploadLimit(bytes: number): string {
  if (bytes >= GIB) {
    return `${Math.round((bytes / GIB) * 10) / 10} GB`;
  }
  return `${Math.round(bytes / MIB)} MB`;
}
