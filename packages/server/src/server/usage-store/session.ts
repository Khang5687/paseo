import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import type { UsageStoreReader } from "./reader.js";

type ReportRequest = Extract<SessionInboundMessage, { type: "usage_store.get_report.request" }>;

export interface UsageStoreSessionDependencies {
  emit: (msg: SessionOutboundMessage, source?: object) => void;
  reader: UsageStoreReader;
  logger: pino.Logger;
  now?: () => number;
}

/** The `usage_store.*` requests of one client session. Fork-only (docs/usage-page.md). */
export class UsageStoreSession {
  constructor(private readonly deps: UsageStoreSessionDependencies) {}

  dispatch(msg: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (msg.type === "usage_store.get_report.request") return this.handleReport(msg, source);
    return undefined;
  }

  private async handleReport(msg: ReportRequest, source?: object): Promise<void> {
    let payload: Extract<
      SessionOutboundMessage,
      { type: "usage_store.get_report.response" }
    >["payload"];
    try {
      const report = await this.deps.reader.report({
        todayStartMs: msg.todayStartMs,
        weekStartMs: msg.weekStartMs,
        monthStartMs: msg.monthStartMs,
        dayStartsMs: msg.dayStartsMs,
        nowMs: (this.deps.now ?? Date.now)(),
      });
      payload = { requestId: msg.requestId, report, error: null };
    } catch (error) {
      this.deps.logger.warn({ err: error }, "Usage store report failed");
      payload = { requestId: msg.requestId, report: null, error: getErrorMessage(error) };
    }
    this.deps.emit({ type: "usage_store.get_report.response", payload }, source);
  }
}
