/** One file a media address serves. */
export interface MediaFile {
  size: number;
  mimeType: string;
  /** Changes when the bytes do. */
  version: string;
  stream(start: number, end: number): AsyncIterable<Uint8Array>;
}

export interface MediaRequest {
  method: string;
  range: string | null;
  ifRange: string | null;
}

export interface MediaAnswer {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array> | null;
}

/** Answers a player's request the way a web server with Range support does (RFC 9110, 14.2). */
export function answerMediaRequest(file: MediaFile | null, request: MediaRequest): MediaAnswer {
  if (!file) return refuse(404);
  if (request.method !== "GET" && request.method !== "HEAD") {
    return refuse(405, { allow: "GET, HEAD" });
  }
  const etag = `"${encodeURIComponent(file.version)}"`;
  const headers = {
    // The type is the host's word, and in a browser the address has the app's origin.
    "content-type": /^(video|audio)\/[\w.+-]+$/.test(file.mimeType)
      ? file.mimeType
      : "application/octet-stream",
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox",
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    etag,
  };
  // A player that resumes an older version gets the whole new one, not the middle of it.
  const wantsPart = request.range !== null && (!request.ifRange || request.ifRange === etag);
  const range = wantsPart ? parseRange(request.range!, file.size) : null;
  if (range === "unsatisfiable") {
    return refuse(416, { "content-range": `bytes */${file.size}` });
  }
  const { start, end } = range ?? { start: 0, end: file.size };
  return {
    status: range ? 206 : 200,
    headers: {
      ...headers,
      "content-length": String(end - start),
      ...(range ? { "content-range": `bytes ${start}-${end - 1}/${file.size}` } : {}),
    },
    body: request.method === "HEAD" ? null : file.stream(start, end),
  };
}

function refuse(status: number, headers: Record<string, string> = {}): MediaAnswer {
  return { status, headers: { ...headers, "content-length": "0" }, body: null };
}

/**
 * One byte range as `start` and `end`, end not included. Null for a header that a server may
 * ignore: another unit, more than one range, or a malformed one.
 */
function parseRange(
  header: string,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size };
  }
  const start = Number(match[1]);
  const last = match[2] ? Number(match[2]) : size - 1;
  if (match[2] && last < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(last + 1, size) };
}
