// Daemon-scoped client for `omp auth-gateway stdio`. OMP holds the provider login (the Mistral
// subscription), so Paseo sends cleanup requests through one long-lived child instead of reading
// any OMP credential or calling a provider itself. Protocol: oh-my-pi docs/auth-broker-gateway.md
// ("stdio"): a request is one JSON line on stdin; answers are `{id,status,body}` lines on stdout,
// preceded by `{ready:true,version}`. Requests may answer out of order, so id correlates them.

import { StringDecoder } from "node:string_decoder";
import { homedir } from "node:os";
import { join } from "node:path";

import { spawnProcess } from "../../../utils/spawn.js";
import { findExecutable } from "../../../executable-resolution/executable-resolution.js";

export const OMP_AUTH_GATEWAY_READY_TIMEOUT_MS = 5000;

export interface OmpGatewayResponse {
  status: number;
  body: unknown;
}

export interface OmpAuthGateway {
  request(
    body: Record<string, unknown>,
    options: { timeoutMs: number },
  ): Promise<OmpGatewayResponse>;
  close(): Promise<void>;
}

/** A non-OMP gateway for tests and legacy wiring; the real one is `createOmpAuthGateway`. */
export function unavailableOmpAuthGateway(
  reason = "omp auth gateway not configured",
): OmpAuthGateway {
  return {
    request: async () => {
      throw new OmpGatewayFailure(reason);
    },
    close: async () => undefined,
  };
}

/** The slice of a spawned child the gateway uses; a fake implements it in tests. */
export interface OmpGatewayChild {
  stdin: { write(chunk: string): boolean; end(): void };
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export type OmpGatewayChildFactory = () => OmpGatewayChild;

/** OMP_COMMAND, else `omp`; user-local bin dirs cover daemon PATHs that miss shell installs. */
export async function resolveOmpExecutable(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const home = env.HOME?.trim() || homedir();
  const fallbackDirs = [
    env.XDG_BIN_HOME?.trim(),
    home ? join(home, ".local", "bin") : undefined,
  ].filter((dir): dir is string => Boolean(dir));
  return await findExecutable(env.OMP_COMMAND?.trim() || "omp", {
    env,
    probe: false,
    fallbackDirs,
  });
}

export interface OmpAuthGatewayFactoryOptions {
  paseoHome: string;
  env: NodeJS.ProcessEnv;
  resolveCommand: () => Promise<string | null>;
  logger: { warn(obj: Record<string, unknown>, msg: string): void };
  /** Injectable so tests can prove laziness and one shared child without an OMP install. */
  spawn?: (command: string, args: string[], options: unknown) => OmpGatewayChild;
}

/** Builds one lazy gateway for the daemon. Concurrent first calls share the same child. */
export function createOmpAuthGateway(options: OmpAuthGatewayFactoryOptions): OmpAuthGateway {
  let child: OmpAuthGatewayClient | null = null;
  let starting: Promise<OmpAuthGatewayClient> | null = null;
  let command: string | null | undefined;
  let closed = false;

  const resolveCommand = async () => {
    if (command === undefined) command = await options.resolveCommand();
    return command;
  };

  const gateway = async (): Promise<OmpAuthGatewayClient> => {
    if (closed) throw new OmpGatewayFailure("gateway closed");
    if (child) return child;
    if (starting) return await starting;
    starting = (async () => {
      const resolved = await resolveCommand();
      if (!resolved) throw new OmpGatewayFailure("omp executable not found");
      if (closed) throw new OmpGatewayFailure("gateway closed");
      const spawn =
        options.spawn ??
        ((cmd, args, spawnOptions) =>
          spawnProcess(
            cmd,
            args,
            spawnOptions as Parameters<typeof spawnProcess>[2],
          ) as OmpGatewayChild);
      child = new OmpAuthGatewayClient({
        spawnChild: () =>
          spawn(resolved, ["auth-gateway", "stdio"], {
            cwd: options.paseoHome,
            env: options.env,
            stdio: ["pipe", "pipe", "pipe"],
          }),
        logger: options.logger,
      });
      return child;
    })();
    try {
      return await starting;
    } finally {
      starting = null;
    }
  };

  return {
    request: async (body, requestOptions) => (await gateway()).request(body, requestOptions),
    close: async () => {
      closed = true;
      const current = child;
      child = null;
      const pendingStart = starting;
      starting = null;
      await current?.close();
      await pendingStart?.then((started) => started.close()).catch(() => undefined);
    },
  };
}

export class OmpGatewayFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OmpGatewayFailure";
  }
}

export interface OmpAuthGatewayOptions {
  spawnChild: OmpGatewayChildFactory;
  logger: { warn(obj: Record<string, unknown>, msg: string): void };
  readyTimeoutMs?: number;
  /** Keeps a stderr tail for diagnostics; never logs it unless the child exits. */
  stderrChars?: number;
  /** Real timers in the daemon; fake timers in tests. */
  timers?: GatewayTimers;
}

interface GatewayTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

interface Pending {
  resolve: (response: OmpGatewayResponse) => void;
  reject: (error: Error) => void;
  timer: unknown;
}

export class OmpAuthGatewayClient implements OmpAuthGateway {
  private child: OmpGatewayChild | null = null;
  private startPromise: Promise<void> | null = null;
  private ready = false;
  private closed = false;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private stderrTail = "";
  private readonly timers: GatewayTimers;

  constructor(private readonly options: OmpAuthGatewayOptions) {
    this.timers = options.timers ?? {
      setTimeout: (callback, ms) => {
        const timer = setTimeout(callback, ms);
        timer.unref?.();
        return timer;
      },
      clearTimeout: (timer) => clearTimeout(timer as NodeJS.Timeout),
    };
  }

  async request(
    body: Record<string, unknown>,
    options: { timeoutMs: number },
  ): Promise<OmpGatewayResponse> {
    if (this.closed) throw new OmpGatewayFailure("gateway closed");
    const id = this.nextId++;
    return await new Promise<OmpGatewayResponse>((resolve, reject) => {
      // The owner's limit is the whole wait, including a cold gateway start, so the timer starts
      // before readiness. A late ready must not send a request the caller already stopped awaiting.
      const timer = this.timers.setTimeout(() => {
        this.pending.delete(id);
        reject(new OmpGatewayFailure(`timeout after ${options.timeoutMs} ms`));
      }, options.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      void (async () => {
        await this.ensureReady();
        const child = this.child;
        if (!child) throw new OmpGatewayFailure("gateway exited");
        if (this.pending.get(id)?.resolve !== resolve) return;
        child.stdin.write(`${JSON.stringify({ id, path: "/v1/chat/completions", body })}\n`);
      })().catch((error: unknown) => {
        if (this.pending.get(id)?.resolve !== resolve) return;
        this.pending.delete(id);
        this.timers.clearTimeout(timer);
        reject(error instanceof Error ? error : new OmpGatewayFailure(String(error)));
      });
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const child = this.child;
    this.child = null;
    this.startPromise = null;
    this.ready = false;
    this.failPending(new OmpGatewayFailure("gateway closed"));
    if (!child) return;
    try {
      child.stdin.end();
    } catch {}
    child.kill("SIGTERM");
  }

  private async ensureReady(): Promise<void> {
    if (this.ready && this.child) return;
    if (this.startPromise) return await this.startPromise;
    this.startPromise = this.start();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async start(): Promise<void> {
    const child = this.options.spawnChild();
    this.child = child;
    this.ready = false;
    this.stderrTail = "";
    const decoder = new StringDecoder("utf8");
    let buffered = "";
    let ready = false;
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const readyTimer = this.timers.setTimeout(() => {
      if (ready) return;
      ready = true;
      rejectReady(new OmpGatewayFailure("gateway did not become ready"));
      this.handleExit(child, "did not become ready");
      child.kill("SIGTERM");
    }, this.options.readyTimeoutMs ?? OMP_AUTH_GATEWAY_READY_TIMEOUT_MS);
    const onFrame = (value: unknown) => {
      if (!isGatewayFrame(value)) return;
      if (!ready) {
        if (value.ready !== true) return;
        ready = true;
        this.ready = true;
        this.timers.clearTimeout(readyTimer);
        resolveReady();
        return;
      }
      if (typeof value.id !== "number") return;
      const pending = this.pending.get(value.id);
      if (!pending) return; // late answer after a timeout
      this.pending.delete(value.id);
      this.timers.clearTimeout(pending.timer);
      pending.resolve({
        status: typeof value.status === "number" ? value.status : 502,
        body: value.body,
      });
    };

    child.stdout.on("data", (chunk: Buffer | string) => {
      buffered += decoder.write(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        const line = buffered.slice(0, newline).replace(/\r$/, "");
        buffered = buffered.slice(newline + 1);
        if (line.trim()) {
          try {
            onFrame(JSON.parse(line));
          } catch {
            this.options.logger.warn({}, "omp auth-gateway sent a malformed line");
          }
        }
        newline = buffered.indexOf("\n");
      }
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      const cap = this.options.stderrChars ?? 4096;
      this.stderrTail = `${this.stderrTail}${String(chunk)}`.slice(-cap);
    });
    child.once("error", (error) => {
      this.timers.clearTimeout(readyTimer);
      if (!ready) {
        ready = true;
        rejectReady(new OmpGatewayFailure(`gateway failed to start: ${error.message}`));
      }
      this.handleExit(child, `spawn error: ${error.message}`);
    });
    child.once("exit", (code, signal) => {
      this.timers.clearTimeout(readyTimer);
      if (!ready) {
        ready = true;
        rejectReady(
          new OmpGatewayFailure(`gateway exited before ready (${exitCode(code, signal)})`),
        );
      }
      this.handleExit(child, `exit ${exitCode(code, signal)}`);
    });

    await readyPromise;
  }

  private handleExit(child: OmpGatewayChild, reason: string): void {
    if (this.child !== child) return;
    this.child = null;
    this.ready = false;
    const stderr = this.stderrTail.trim();
    if (stderr) {
      this.options.logger.warn({ stderr: stderr.slice(-1000) }, `omp auth-gateway ${reason}`);
    }
    this.failPending(new OmpGatewayFailure(`gateway ${reason}`));
  }

  private failPending(error: Error): void {
    for (const pending of this.pending.values()) {
      this.timers.clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

function isGatewayFrame(value: unknown): value is {
  ready?: unknown;
  id?: unknown;
  status?: unknown;
  body?: unknown;
} {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exitCode(code: number | null, signal: NodeJS.Signals | null): string {
  if (code !== null) return `code ${code}`;
  return signal ? `signal ${signal}` : "unknown";
}
