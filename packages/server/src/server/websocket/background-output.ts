import { DiffOpcode, FileTransferOpcode } from "@getpaseo/protocol/binary-frames/index";
import type { SessionOutboundMessage, WSOutboundMessage } from "@getpaseo/protocol/messages";

const BACKGROUND_OPCODES: ReadonlySet<number> = new Set([
  ...Object.values(FileTransferOpcode),
  ...Object.values(DiffOpcode),
]);

const BACKGROUND_MESSAGE_TYPES: ReadonlySet<SessionOutboundMessage["type"]> = new Set([
  // A file read ends with its response, so the response keeps its place behind the bytes.
  "file_explorer_response",
  "files.copies.read.response",
  "subscribe_checkout_diff_response",
  "checkout_diff_update",
  "checkout.diff.get.response",
  "checkout.commits.file_diff.response",
  "project_icon_response",
  "project.icon.get.response",
]);

/**
 * Bulky output that chat text, status and answers may overtake: files, file lists, diffs, icons
 * and older history. A type belongs here only when no message outside this list relies on arriving
 * after it. A chat's latest rows do not qualify: the live rows and the status behind them do.
 */
export function isBackgroundMessage(message: WSOutboundMessage): boolean {
  if (message.type !== "session") return false;
  const inner = message.message;
  if (inner.type === "fetch_agent_timeline_response") return inner.payload.direction === "before";
  return BACKGROUND_MESSAGE_TYPES.has(inner.type);
}

export function isBackgroundBinaryFrame(frame: Uint8Array): boolean {
  return BACKGROUND_OPCODES.has(frame[0]!);
}
