export const ANY_TYPE = "*/*";

/**
 * The type Android picks its list of apps by. `typeByName` is Android's own answer for the
 * file's extension; `hostType` is what the host said.
 *
 * Text the host recognised goes out as plain text, because Android's answer for source files is
 * wrong (`.ts` is a video to it) and few apps claim types such as `text/markdown`. A type nobody
 * knows becomes "any", which lists every app that opens files.
 */
export function openWithType(hostType: string | null, typeByName: string | null): string {
  if (hostType?.startsWith("text/")) {
    return hostType === "text/html" || hostType === "text/csv" ? hostType : "text/plain";
  }
  const known = [typeByName, hostType].find(
    (type) => type && type !== "application/octet-stream" && type !== ANY_TYPE,
  );
  return known ?? ANY_TYPE;
}
