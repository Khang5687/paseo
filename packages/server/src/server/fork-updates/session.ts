import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { parseForkUpdatePlatform } from "./feed.js";
import type { ForkUpdatesService } from "./service.js";

type StatusRequest = Extract<SessionInboundMessage, { type: "fork.updates.status.request" }>;
type StatusPayload = Extract<
  SessionOutboundMessage,
  { type: "fork.updates.status.response" }
>["payload"];

/** The `fork.updates.*` requests of one client session. Fork-only (docs/fork-updates.md). */
export class ForkUpdatesSession {
  constructor(
    private readonly emit: (msg: SessionOutboundMessage, source?: object) => void,
    private readonly service: ForkUpdatesService,
    private readonly logger: pino.Logger,
  ) {}

  dispatch(msg: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (msg.type !== "fork.updates.status.request") return undefined;
    return this.handleStatus(msg, source);
  }

  private async handleStatus(msg: StatusRequest, source?: object): Promise<void> {
    const payload = await this.status(msg).catch((error: unknown): StatusPayload => {
      this.logger.warn({ err: error }, "Fork update status failed");
      return {
        requestId: msg.requestId,
        feed: false,
        newest: null,
        updateAvailable: false,
        changes: [],
        builds: [],
        error: getErrorMessage(error),
      };
    });
    this.emit({ type: "fork.updates.status.response", payload }, source);
  }

  private async status(msg: StatusRequest): Promise<StatusPayload> {
    const platform = parseForkUpdatePlatform(msg.platform);
    const empty = { feed: false, newest: null, updateAvailable: false, changes: [], builds: [] };
    const status = platform
      ? await this.service.status({ platform, sha: msg.sha, pushToken: msg.pushToken })
      : empty;
    const newest = status.newest;
    // Only a phone downloads the build itself; the Mac installs through its own script.
    const apk = platform === "android" ? (newest?.phone ?? null) : null;
    return {
      requestId: msg.requestId,
      feed: status.feed,
      newest: newest
        ? {
            id: newest.id,
            sha: newest.sha,
            builtAt: newest.builtAt,
            path: apk?.path ?? null,
            bytes: apk?.bytes ?? null,
            ...(apk?.url ? { url: apk.url } : {}),
          }
        : null,
      updateAvailable: status.updateAvailable,
      changes: status.changes,
      builds: status.builds.map(({ id, sha, builtAt, changes }) => ({ id, sha, builtAt, changes })),
      error: null,
    };
  }
}
