// A stand-in is a model answering in place of the one a chat is set to. OMP chooses it from
// its own `retry.fallbackChains` and goes back by itself; Paseo says so and never saves it.
import { open, type FileHandle } from "node:fs/promises";

export interface OmpStandIn {
  /** `provider/id` of the model that cannot be used. */
  for: string;
  /** `provider/id` of the model answering instead. */
  model: string;
}

export interface OmpSessionStandIn {
  standIn: OmpStandIn | null;
  /** `provider/id` of the model behind the last reply that did not fail. */
  lastReplyModel: string | null;
  /** How much of the session file it took to answer. */
  bytesRead: number;
}

// What one line of a session file says about who was answering. A model change with no
// `fallback` is a model somebody chose; with one, `for` is the model it moved away from.
type SessionEvent =
  | { kind: "reply"; model: string }
  | { kind: "change"; fallback: OmpStandIn | null };

interface SessionLine {
  type?: unknown;
  model?: unknown;
  resolvedModelIsFallback?: unknown;
  fallback?: { from?: unknown };
  message?: { role?: unknown; provider?: unknown; model?: unknown; stopReason?: unknown };
}

/** OMP writes selectors with a thinking level (`provider/id:high`). */
export function stripOmpThinkingSuffix(selector: string): string {
  return selector.replace(/:(off|minimal|low|medium|high|xhigh|max|auto|persistent)$/, "");
}

/** OMP's two wordings for a turn it cannot send for want of a login. */
export function isOmpNoCredentialError(error: string): boolean {
  return /^No API key (found for|for provider:) /.test(error);
}

/** OMP exits at startup when `--model` names a model its catalog does not have. */
export function isOmpUnknownModelError(error: unknown): boolean {
  return error instanceof Error && /Model "[^"]+" not found/.test(error.message);
}

export function describeOmpStandIn(unusable: string, standingIn: string): string {
  return `${unusable} can't be used right now. ${standingIn} is standing in.`;
}

export function describeOmpReturn(model: string): string {
  return `Back on ${model}.`;
}

export function describeOmpUnavailableModel(model: string): string {
  return `${model} is not available in OMP right now. Its login may be missing, turned off or paused by a usage limit. This chat waits: turn the login on, or pick another model.`;
}

function readSessionEvent(line: string): SessionEvent | null {
  let entry: SessionLine;
  try {
    entry = JSON.parse(line) as SessionLine;
  } catch {
    // A half-written last line says nothing.
    return null;
  }
  if (entry.type === "model_change") {
    const from = entry.fallback?.from;
    if (entry.resolvedModelIsFallback !== true || typeof from !== "string") {
      return { kind: "change", fallback: null };
    }
    if (typeof entry.model !== "string") return null;
    return {
      kind: "change",
      fallback: { for: stripOmpThinkingSuffix(from), model: stripOmpThinkingSuffix(entry.model) },
    };
  }
  const message = entry.message;
  if (entry.type !== "message" || message?.role !== "assistant") return null;
  if (message.stopReason === "error" || message.stopReason === "aborted") return null;
  if (typeof message.provider !== "string" || typeof message.model !== "string") return null;
  return { kind: "reply", model: `${message.provider}/${message.model}` };
}

// Whether nothing older than `event` can change the answer. `newer` is the fallback read just
// before it, which an older one matters to only by having led into it.
function endsWalk(event: SessionEvent, newer: OmpStandIn | null, chatModel?: string): boolean {
  if (event.kind === "reply") return event.model === chatModel;
  const { fallback } = event;
  if (!fallback || fallback.for === chatModel) return true;
  return newer !== null && fallback.model !== newer.for;
}

function replaySessionEvents(newestFirst: SessionEvent[]): OmpStandIn | null {
  return newestFirst.reduceRight<OmpStandIn | null>((standIn, event) => {
    if (event.kind === "reply") return event.model === standIn?.for ? null : standIn;
    const { fallback } = event;
    if (!fallback) return null;
    // A fallback from a stand-in still stands in for the first model.
    return {
      for: standIn?.model === fallback.for ? standIn.for : fallback.for,
      model: fallback.model,
    };
  }, null);
}

// A session file runs to hundreds of megabytes and one line (a tool result with images) to
// tens, and a daemon restart reads many at once, so it is read from the end in chunks.
const SESSION_CHUNK_BYTES = 64 * 1024;
// Enough of a line to tell a model change or a reply from everything else.
const SESSION_LINE_HEAD_BYTES = 512;
// With no chosen model, a long chat's last model change can be anywhere, so the walk stops
// here and answers from what it saw. Larger than any one line seen (22 MB).
const UNCHOSEN_SCAN_LIMIT_BYTES = 32 * 1024 * 1024;

interface SessionLineSpan {
  start: number;
  end: number;
  /** The chunk being walked, which holds the line's start, and its place in the file. */
  chunk: Buffer;
  chunkStart: number;
}

async function* walkLinesBackward(
  handle: FileHandle,
  size: number,
  count: (bytes: number) => void,
): AsyncGenerator<SessionLineSpan> {
  const buffer = Buffer.allocUnsafe(Math.min(SESSION_CHUNK_BYTES, size));
  let chunkStart = size;
  let end = size;
  let chunk = buffer.subarray(0, 0);
  while (chunkStart > 0) {
    const length = Math.min(buffer.length, chunkStart);
    chunkStart -= length;
    const { bytesRead } = await handle.read(buffer, 0, length, chunkStart);
    count(bytesRead);
    chunk = buffer.subarray(0, bytesRead);
    for (let at = chunk.lastIndexOf(10); at >= 0; ) {
      yield { start: chunkStart + at + 1, end, chunk, chunkStart };
      end = chunkStart + at;
      at = at === 0 ? -1 : chunk.lastIndexOf(10, at - 1);
    }
  }
  yield { start: 0, end, chunk, chunkStart };
}

// The line's text, when it can say who was answering. Other lines are never held whole.
async function readSessionLine(
  handle: FileHandle,
  line: SessionLineSpan,
  count: (bytes: number) => void,
): Promise<string | null> {
  const read = async (length: number): Promise<Buffer> => {
    const from = line.start - line.chunkStart;
    if (from + length <= line.chunk.length) return line.chunk.subarray(from, from + length);
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, line.start);
    count(bytesRead);
    return buffer.subarray(0, bytesRead);
  };
  const length = line.end - line.start;
  if (length <= 0) return null;
  const head = await read(Math.min(SESSION_LINE_HEAD_BYTES, length));
  if (!head.includes('"type":"model_change"') && !head.includes('"role":"assistant"')) return null;
  return (await read(length)).toString("utf8");
}

/**
 * What a session file says about who was answering when it was last written. Reads back from
 * the end only as far as the answer needs: with the chat's own model known, to its last reply
 * or to the fallback that left it.
 */
export async function readOmpSessionStandIn(
  sessionFile: string,
  chatModel?: string,
): Promise<OmpSessionStandIn> {
  const events: SessionEvent[] = [];
  let bytesRead = 0;
  const count = (bytes: number): void => {
    bytesRead += bytes;
  };
  try {
    const handle = await open(sessionFile, "r");
    try {
      const { size } = await handle.stat();
      let newer: OmpStandIn | null = null;
      for await (const line of walkLinesBackward(handle, size, count)) {
        if (!chatModel && size - line.start > UNCHOSEN_SCAN_LIMIT_BYTES) break;
        const text = await readSessionLine(handle, line, count);
        const event = text === null ? null : readSessionEvent(text);
        if (!event) continue;
        events.push(event);
        if (endsWalk(event, newer, chatModel)) break;
        if (event.kind === "change") newer = event.fallback;
      }
    } finally {
      await handle.close();
    }
  } catch {
    // No session file yet, so nobody has stood in.
  }
  const lastReply = events.find((event) => event.kind === "reply");
  return {
    standIn: replaySessionEvents(events),
    lastReplyModel: lastReply?.model ?? null,
    bytesRead,
  };
}

/** The list OMP would walk for a model: its own entry, else the default one. */
export function parseOmpFallbackModels(configOutput: string, model: string): string[] {
  const parsed = JSON.parse(configOutput) as { value?: Record<string, unknown> };
  const chain = parsed.value?.[model] ?? parsed.value?.default;
  if (!Array.isArray(chain)) return [];
  return chain.filter(
    (entry): entry is string => typeof entry === "string" && !entry.includes("*"),
  );
}
