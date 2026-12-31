import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { Logger } from "pino";
import { z } from "zod";

import { createProviderEnv, type ProviderRuntimeSettings } from "../../provider-launch-config.js";
import {
  JSONL_RPC_NO_TIMEOUT,
  JsonlRpcProcess,
  type JsonlRpcLaunch,
} from "../jsonl-rpc-process.js";
import { ProviderStreamLimitError } from "../jsonl-frame-decoder.js";
import { execCommand } from "../../../../utils/spawn.js";
import { writeOmpConfigOverlay } from "./config-overlay.js";
import { parseOmpFallbackModels } from "./stand-in.js";
import {
  createOmpIntegrationExtensionFile,
  type OmpIntegrationExtensionFile,
} from "./integration-extension.js";
import { establishOmpProtocol } from "./protocol-session.js";
import {
  buildOmpLaunch,
  type OmpRuntime,
  type OmpRuntimeLaunch,
  type OmpRuntimeSession,
  type OmpPromptInput,
  type OmpStartSessionInput,
} from "./runtime.js";
import {
  OmpBranchMessagesResultSchema,
  OmpBranchResultSchema,
  OmpCommandsResultSchema,
  OmpEventFilterResultSchema,
  type OmpEventFilter,
  type OmpEventFilterResult,
  type OmpExtensionUiResponse,
  OmpHostToolsResultSchema,
  OmpMessagesResultSchema,
  OmpModelSchema,
  OmpModelsResultSchema,
  OmpPromptAckSchema,
  OmpRpcCommandSchema,
  parseOmpRuntimeEvent,
  OmpGoalCommandResultSchema,
  OmpSessionStateSchema,
  OmpSessionStatsSchema,
  type OmpThinkingLevel,
  type OmpGoalAction,
  type OmpGoalModeState,
  type OmpAgentMessage,
  type OmpModel,
  type OmpPromptAck,
  type OmpRpcCommand,
  type OmpRpcHostToolDefinition,
  type OmpRpcHostToolResult,
  type OmpRpcHostToolUpdate,
  type OmpRpcSlashCommand,
  type OmpRuntimeEvent,
  type OmpSessionState,
  type OmpSessionStats,
  type OmpSubagentSubscriptionLevel,
} from "./rpc-types.js";

const DEFAULT_OMP_COMMAND: [string, ...string[]] = [process.env.OMP_COMMAND ?? "omp"];
const DEFAULT_COMMANDS_RPC_NAME = "get_available_commands";
// OMP's builtin that rediscovers skills and file slash commands. Paseo runs it for OMP builds
// without `refresh_commands`, and drops its confirmation line so it never reaches the timeline.
// The line is dropped by position, not text: OMP rewords it between releases ("Plugins
// reloaded." before 19.x, "Reloaded plugin skills and slash commands. ..." in 19.x).
const RELOAD_PLUGINS_COMMAND = "reload-plugins";

export interface OmpCliRuntimeOptions {
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  command?: [string, ...string[]];
  commandsRpcName?: "get_available_commands";
  readyTimeoutMs?: number;
  requestTimeoutMs?: number;
  spawnProcess?: (launch: OmpRuntimeLaunch) => ChildProcessWithoutNullStreams;
}

export class OmpCliRuntime implements OmpRuntime {
  private readonly command: [string, ...string[]];
  private readonly commandsRpcName: "get_available_commands";
  private readonly spawnProcess?: (launch: OmpRuntimeLaunch) => ChildProcessWithoutNullStreams;

  constructor(private readonly options: OmpCliRuntimeOptions) {
    this.command = options.command ?? DEFAULT_OMP_COMMAND;
    this.commandsRpcName = options.commandsRpcName ?? DEFAULT_COMMANDS_RPC_NAME;
    this.spawnProcess = options.spawnProcess;
  }

  async readFallbackModels(
    input: Parameters<OmpRuntime["readFallbackModels"]>[0],
  ): Promise<string[]> {
    const launch = buildOmpLaunch({
      command: this.command,
      runtimeSettings: this.options.runtimeSettings,
      session: { cwd: input.cwd, env: input.env },
    });
    // `buildOmpLaunch` adds the RPC mode, which `config get` does not take.
    const [command, ...args] = [
      ...(input.wrap ?? []),
      ...launch.argv.slice(0, launch.argv.indexOf("--mode")),
      "config",
      "get",
      "retry.fallbackChains",
      "--json",
    ];
    const { stdout } = await execCommand(command, args, {
      cwd: input.cwd,
      env: createProviderEnv({ baseEnv: globalThis.process.env, overlays: [launch.env] }),
      timeout: this.options.requestTimeoutMs,
    });
    return parseOmpFallbackModels(stdout, input.model);
  }

  async startSession(input: OmpStartSessionInput): Promise<OmpRuntimeSession> {
    const integrationExtension = await createOmpIntegrationExtensionFile(
      input.systemPrompt?.trim(),
      { startModel: input.model, standsInFor: input.standsInFor },
    );
    let env: Record<string, string>;
    let process: JsonlRpcProcess;
    try {
      input.signal?.throwIfAborted();
      ({ env, process } = this.spawnOmp(input, integrationExtension.path));
    } catch (error) {
      await integrationExtension.cleanup();
      throw error;
    }
    const handleAbort = () => void process.close(input.signal?.reason).catch(() => undefined);
    input.signal?.addEventListener("abort", handleAbort, { once: true });
    try {
      await establishOmpProtocol(process, this.options.logger, {
        readyTimeoutMs: this.options.readyTimeoutMs,
        requestTimeoutMs: this.options.requestTimeoutMs,
      });
      input.signal?.throwIfAborted();
      return new OmpCliRuntimeSession(process, this.commandsRpcName, env, integrationExtension);
    } catch (error) {
      const startupError = error instanceof Error ? error : new Error(String(error));
      await process.close(startupError);
      await integrationExtension.cleanup();
      throw startupError;
    } finally {
      input.signal?.removeEventListener("abort", handleAbort);
    }
  }

  private spawnOmp(
    input: OmpStartSessionInput,
    extensionPath: string,
  ): { env: Record<string, string>; process: JsonlRpcProcess } {
    const launch = buildOmpLaunch({
      command: this.command,
      runtimeSettings: this.options.runtimeSettings,
      session: {
        ...input,
        extraArgs: [...(input.extraArgs ?? []), "--extension", extensionPath],
      },
    });
    launch.argv.push("--config", writeOmpConfigOverlay());
    const env = createProviderEnv({
      baseEnv: globalThis.process.env,
      overlays: [launch.env],
    });
    launch.env = env;
    const [command, ...args] = launch.argv;
    const processLaunch: JsonlRpcLaunch = {
      command,
      args,
      cwd: launch.cwd,
      env: launch.env,
      wrap: launch.wrap,
    };
    const spawn = this.spawnProcess;
    const process = new JsonlRpcProcess({
      launch: processLaunch,
      logger: this.options.logger,
      diagnosticName: "OMP RPC",
      defaultRequestTimeoutMs: this.options.requestTimeoutMs,
      // OMP shares a per-user daemon with every other OMP session. Signal only
      // this session's process on a graceful close; tree-signaling descendants
      // takes the daemon down and latches the other sessions' lease clients.
      // A launch wrap makes the direct child a wrapper, so a process-only signal
      // can leave the wrapped OMP alive on platforms without signal forwarding.
      // Keep the tree scope for wrapped launches; the force path still kills the
      // tree if OMP does not exit.
      gracefulSignalScope: launch.wrap ? "tree" : "process",
      ...(spawn ? { spawn: () => spawn(launch) } : {}),
    });
    return { env, process };
  }
}

class OmpCliRuntimeSession implements OmpRuntimeSession {
  private readonly subscribers = new Set<(event: OmpRuntimeEvent) => void>();
  private refreshCommandsUnsupported = false;
  // One entry per silent `/reload-plugins` still waiting for its response; `outputDropped` flips
  // once that reload's own command_output has been swallowed.
  private readonly silentReloads: Array<{ outputDropped: boolean }> = [];
  activeBranchEntryId?: string;

  constructor(
    private readonly process: JsonlRpcProcess,
    private readonly commandsRpcName: "get_available_commands",
    private readonly launchEnvironment: Record<string, string>,
    private readonly integrationExtension: OmpIntegrationExtensionFile,
  ) {
    process.onMessage((message) => {
      const event = parseOmpRuntimeEvent(message);
      if (!event) {
        return;
      }
      // OMP writes the builtin's output before its prompt response, so it lands while the reload
      // is still pending. Drop one command_output per silent reload, whatever its text; anything
      // past that, or outside the window, reaches the chat.
      if (event.type === "command_output") {
        const reload = this.silentReloads.find((pending) => !pending.outputDropped);
        if (reload) {
          reload.outputDropped = true;
          return;
        }
      }
      this.emit(event);
    });
    process.onExit(({ error, code, signal, stopTimedOut }) => {
      this.emit({
        type: "process_exit",
        error: error.message,
        code,
        signal,
        ...(error instanceof ProviderStreamLimitError ? { streamLimit: true } : {}),
        ...(stopTimedOut ? { stopTimedOut } : {}),
      });
    });
  }

  get environment(): Record<string, string> {
    return this.launchEnvironment;
  }

  onEvent(callback: (event: OmpRuntimeEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  async prompt({ message, images, streamingBehavior }: OmpPromptInput): Promise<OmpPromptAck> {
    const { id: requestId, promise } = this.process.startRequest({
      type: "prompt",
      message,
      ...(images?.length ? { images } : {}),
      ...(streamingBehavior ? { streamingBehavior: streamingBehavior } : {}),
    });
    const ack = OmpPromptAckSchema.parse(await promise) ?? {};
    return { requestId, ...ack };
  }

  async compact(customInstructions?: string): Promise<unknown> {
    return await this.request(
      {
        type: "compact",
        ...(customInstructions ? { customInstructions } : {}),
      },
      JSONL_RPC_NO_TIMEOUT,
    );
  }

  async setAutoCompaction(enabled: boolean): Promise<void> {
    await this.request({ type: "set_auto_compaction", enabled });
  }

  async goal(action: OmpGoalAction): Promise<OmpGoalModeState | null> {
    const result = await this.request({ type: "goal", ...action });
    return OmpGoalCommandResultSchema.parse(result).state;
  }

  async abort(canRetire?: () => boolean): Promise<void> {
    await this.requestStopWork({ type: "abort" }, canRetire);
  }

  async getState(): Promise<OmpSessionState> {
    return OmpSessionStateSchema.parse(await this.request({ type: "get_state" }));
  }

  async setFastMode(enabled: boolean): Promise<{ enabled: boolean; active: boolean }> {
    const result = await this.request({ type: "set_fast_mode", enabled });
    return z.object({ enabled: z.boolean(), active: z.boolean() }).parse(result);
  }

  async getMessages(): Promise<OmpAgentMessage[]> {
    const data = OmpMessagesResultSchema.parse(await this.request({ type: "get_messages" }));
    return data.messages ?? [];
  }

  async getAvailableModels(timeoutMs?: number | null): Promise<OmpModel[]> {
    const data = OmpModelsResultSchema.parse(
      await this.request({ type: "get_available_models" }, timeoutMs),
    );
    return data.models ?? [];
  }

  async setModel(provider: string, modelId: string): Promise<OmpModel> {
    return OmpModelSchema.parse(await this.request({ type: "set_model", provider, modelId }));
  }

  async setThinkingLevel(level: OmpThinkingLevel): Promise<void> {
    await this.request({ type: "set_thinking_level", level });
  }

  async getSessionStats(): Promise<OmpSessionStats> {
    // COMPAT(ompGetStateFallback): added in v0.1.105 — older OMP binaries
    // lack the `get_session_stats` RPC command; fall back to extracting
    // context window usage from `get_state`. Remove after 2027-01-10 once the
    // supported OMP floor includes `get_session_stats`.
    let stats: OmpSessionStats | undefined;
    try {
      stats = OmpSessionStatsSchema.parse(await this.request({ type: "get_session_stats" }));
    } catch {
      // get_session_stats not supported by this binary — will try get_state below
    }
    if (stats?.tokens == null && stats?.cost == null && stats?.contextUsage == null) {
      try {
        const state = OmpSessionStateSchema.parse(await this.request({ type: "get_state" }));
        const ctx = state.contextUsage;
        if (ctx) {
          return {
            contextUsage: {
              tokens: typeof ctx.tokens === "number" ? ctx.tokens : undefined,
              contextWindow: typeof ctx.contextWindow === "number" ? ctx.contextWindow : undefined,
            },
          };
        }
      } catch {
        // get_state also failed — nothing we can do
      }
    }
    return stats ?? {};
  }

  async getCommands(): Promise<OmpRpcSlashCommand[]> {
    const data = OmpCommandsResultSchema.parse(await this.request({ type: this.commandsRpcName }));
    return data.commands ?? [];
  }

  async refreshCommands(): Promise<OmpRpcSlashCommand[]> {
    if (!this.refreshCommandsUnsupported) {
      try {
        const data = OmpCommandsResultSchema.parse(
          await this.request({ type: "refresh_commands" }),
        );
        return data.commands ?? [];
      } catch (error) {
        // COMPAT(ompRefreshCommands): added in v0.11.0, remove after 2027-04-07 once the
        // minimum supported OMP version answers `refresh_commands`. Older binaries reject it
        // as an unknown command; rediscover through `/reload-plugins` instead.
        if (!(error instanceof Error) || error.message !== "Unknown command: refresh_commands") {
          throw error;
        }
        this.refreshCommandsUnsupported = true;
      }
    }
    const known = await this.getCommands();
    // Only a binary that advertises the builtin runs it locally; anywhere else the text would
    // reach the model as a user prompt.
    if (
      !known.some(
        (command) => command.name === RELOAD_PLUGINS_COMMAND && command.source === "builtin",
      )
    ) {
      return known;
    }
    const reload = { outputDropped: false };
    this.silentReloads.push(reload);
    try {
      await this.request({ type: "prompt", message: `/${RELOAD_PLUGINS_COMMAND}` });
    } finally {
      this.silentReloads.splice(this.silentReloads.indexOf(reload), 1);
    }
    return await this.getCommands();
  }

  async setSubagentSubscription(level: OmpSubagentSubscriptionLevel): Promise<void> {
    await this.request({ type: "set_subagent_subscription", level });
  }

  async setEventFilter(filter: OmpEventFilter): Promise<OmpEventFilterResult> {
    return OmpEventFilterResultSchema.parse(
      (await this.request({ type: "set_event_filter", ...filter })) ?? {},
    );
  }

  async setHostTools(tools: OmpRpcHostToolDefinition[]): Promise<string[]> {
    const data = OmpHostToolsResultSchema.parse(
      await this.request({ type: "set_host_tools", tools }),
    );
    return data.toolNames ?? [];
  }

  sendHostToolResult(result: OmpRpcHostToolResult): void {
    this.process.send({ ...result });
  }

  sendHostToolUpdate(update: OmpRpcHostToolUpdate): void {
    this.process.send({ ...update });
  }

  async branch(entryId: string): Promise<{ text: string }> {
    const data = OmpBranchResultSchema.parse(await this.request({ type: "branch", entryId }));
    if (data.cancelled === true) {
      throw new Error("OMP branch was cancelled");
    }
    if (typeof data.text !== "string") {
      throw new Error("OMP branch response did not include restored prompt text");
    }
    this.activeBranchEntryId = entryId;
    return { text: data.text };
  }

  async getBranchMessages(): Promise<Array<{ entryId: string; text: string }>> {
    const data = OmpBranchMessagesResultSchema.parse(
      await this.request({ type: "get_branch_messages" }),
    );
    return data.messages ?? [];
  }

  async steer(
    message: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
  ): Promise<void> {
    await this.request({ type: "steer", message, ...(images?.length ? { images } : {}) });
  }

  async resume(): Promise<void> {
    await this.request({ type: "resume" });
  }

  async handoff(customInstructions?: string): Promise<void> {
    await this.request({
      type: "handoff",
      ...(customInstructions ? { customInstructions } : {}),
    });
  }

  respondToExtensionUiRequest(id: string, response: OmpExtensionUiResponse): void {
    this.process.send({ type: "extension_ui_response", id, ...response });
  }

  cancelExtensionUiRequest(id: string): void {
    this.respondToExtensionUiRequest(id, { cancelled: true });
  }

  async close(): Promise<void> {
    try {
      await this.process.close(new Error("OMP RPC session is closed"));
    } finally {
      await this.integrationExtension.cleanup();
    }
  }

  private request(command: OmpRpcCommand, timeoutMs?: number | null): Promise<unknown> {
    return this.process.request(OmpRpcCommandSchema.parse(command), timeoutMs);
  }

  private requestStopWork(command: OmpRpcCommand, canRetire?: () => boolean): Promise<void> {
    return this.process.requestStopWork(OmpRpcCommandSchema.parse(command), { canRetire });
  }

  private emit(event: OmpRuntimeEvent): void {
    for (const subscriber of this.subscribers) {
      subscriber(event);
    }
  }
}
