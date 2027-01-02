import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { DaemonPermission } from "@getpaseo/protocol/messages";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import type { RunEnds } from "../../../terminal/run-ends.js";
import type { RunTells } from "./index.js";

type SetRequest = Extract<SessionInboundMessage, { type: "agent.run_tell.set.request" }>;
type WaitRequest = Extract<SessionInboundMessage, { type: "terminal.run.wait_end.request" }>;

/** The run-tells requests of one client session. Fork-only (docs/run-tells.md). */
export class RunTellsSession {
  constructor(
    private readonly deps: {
      emit: (msg: SessionOutboundMessage, source?: object) => void;
      runTells: RunTells;
      /** Null when this host serves no terminals. */
      runEnds: RunEnds | null;
      permissions: () => readonly DaemonPermission[];
      /** Aborts when the client that asked goes away. */
      requestSignal: () => AbortSignal;
      resolveAgentId: (
        identifier: string,
      ) => Promise<{ ok: true; agentId: string } | { ok: false; error: string }>;
    },
  ) {}

  dispatch(msg: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (msg.type === "agent.run_tell.set.request") return this.handleSet(msg, source);
    if (msg.type === "terminal.run.wait_end.request") return this.handleWait(msg, source);
    return undefined;
  }

  private async handleSet(msg: SetRequest, source?: object): Promise<void> {
    const { requestId } = msg;
    const respond = (state: { tell: boolean; told: boolean; error: string | null }) =>
      this.deps.emit(
        {
          type: "agent.run_tell.set.response",
          payload: { requestId, agentId: msg.agentId, ...state },
        },
        source,
      );
    try {
      const resolved = await this.deps.resolveAgentId(msg.agentId);
      if (!resolved.ok) throw new Error(resolved.error);
      const state = await this.deps.runTells.set({
        agentId: resolved.agentId,
        block: msg.block,
        tell: msg.tell,
        run: msg.run,
        permissions: this.deps.permissions(),
      });
      respond({ ...state, error: null });
    } catch (error) {
      respond({ tell: false, told: false, error: getErrorMessage(error) });
    }
  }

  private async handleWait(msg: WaitRequest, source?: object): Promise<void> {
    const { requestId, terminalId, runId } = msg;
    const signal = this.deps.requestSignal();
    try {
      if (!this.deps.runEnds) throw new Error("This host serves no terminals");
      const end = await this.deps.runEnds.wait({ terminalId, runId }, signal);
      this.deps.emit(
        { type: "terminal.run.wait_end.response", payload: { requestId, end, error: null } },
        source,
      );
    } catch (error) {
      if (signal.aborted) return;
      this.deps.emit(
        {
          type: "terminal.run.wait_end.response",
          payload: { requestId, end: null, error: getErrorMessage(error) },
        },
        source,
      );
    }
  }
}
