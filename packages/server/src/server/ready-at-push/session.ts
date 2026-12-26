import { appendFile } from "node:fs/promises";
import path from "node:path";
import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { PRIVATE_FILE_MODE } from "../private-files.js";

type RecordRequest = Extract<SessionInboundMessage, { type: "ready_at_push.record.request" }>;

export interface ReadyAtPushSessionDependencies {
  emit: (msg: SessionOutboundMessage, source?: object) => void;
  paseoHome: string;
  logger: pino.Logger;
}

/**
 * Adds what the phones tell about chats built at a push to `ready-at-push.jsonl`, one entry a line.
 * Fork-only (docs/ready-at-push.md).
 */
export class ReadyAtPushSession {
  constructor(private readonly deps: ReadyAtPushSessionDependencies) {}

  dispatch(msg: SessionInboundMessage, source?: object): Promise<void> | undefined {
    return msg.type === "ready_at_push.record.request" ? this.record(msg, source) : undefined;
  }

  private async record(msg: RecordRequest, source?: object): Promise<void> {
    let error: string | null = null;
    try {
      const lines = msg.entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
      await appendFile(path.join(this.deps.paseoHome, "ready-at-push.jsonl"), lines, {
        mode: PRIVATE_FILE_MODE,
      });
    } catch (cause) {
      this.deps.logger.warn({ err: cause }, "Keeping the ready-at-push log failed");
      error = getErrorMessage(cause);
    }
    this.deps.emit(
      { type: "ready_at_push.record.response", payload: { requestId: msg.requestId, error } },
      source,
    );
  }
}
