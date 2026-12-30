/**
 * Shortens a file path by replacing the home directory prefix with ~.
 * Handles both macOS (/Users/username) and Linux (/home/username) paths.
 */
export function shortenPath(path: string | undefined | null): string {
  if (!path) {
    return "";
  }
  return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

/** The last two names of a path, for a line that cannot show it whole: folders differ at the end. */
export function pathEnd(path: string): string {
  const short = shortenPath(path);
  const names = short.split("/").filter(Boolean);
  return names.length <= 3 ? short : `…/${names.slice(-2).join("/")}`;
}
