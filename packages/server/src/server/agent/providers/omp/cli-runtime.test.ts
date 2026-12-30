import type { ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { EventEmitter } from "node:events";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { PassThrough } from "node:stream";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constant,
  constantFrom,
  oneof,
  record,
  string,
} from "fast-check";
import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml } from "yaml";

import { OmpCliRuntime } from "./cli-runtime.js";
import type { OmpRuntimeLaunch } from "./runtime.js";

type OmpChild = ChildProcessWithoutNullStreams & {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  killedSignals: Array<NodeJS.Signals | number | undefined>;
};

function createOmpChild(options?: {
  supportedProtocolVersions?: number[];
  emitReady?: boolean;
  maxFrameBytes?: number;
}): OmpChild {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    killedSignals: [],
  }) as OmpChild;
  child.kill = ((signal?: NodeJS.Signals | number) => {
    child.killedSignals.push(signal);
    queueMicrotask(() => child.emit("exit", null, signal ?? null));
    return true;
  }) as ChildProcessWithoutNullStreams["kill"];
  // Real OMP writes a `ready` frame immediately after launch; the runtime waits
  // for it before negotiating the RPC protocol. Advertise v1-only by default so
  // the session stays on protocol v1 and command streams are unaffected.
  if (options?.emitReady !== false) {
    child.stdout.write(
      `${JSON.stringify({
        type: "ready",
        protocolVersion: 1,
        supportedProtocolVersions: options?.supportedProtocolVersions ?? [1],
        maxFrameBytes: options?.maxFrameBytes ?? 1024 * 1024,
        maxReassembledFrameBytes: 64 * 1024 * 1024,
      })}\n`,
    );
  }
  // Like OMP 18.3.1+, answer the event filter Paseo sets at startup. Test handlers never see it;
  // they see any later set_event_filter.
  onOmpCommand(child, (command) => {
    if (command.type === "set_event_filter" && !startupEventFilterIds.has(child)) {
      startupEventFilterIds.set(child, command.id);
      child.stdout.write(
        `${JSON.stringify({ id: command.id, type: "response", command: command.type, success: true })}\n`,
      );
    }
  });
  return child;
}

const startupEventFilterIds = new WeakMap<OmpChild, unknown>();

const spawnedLaunches: OmpRuntimeLaunch[] = [];

// Tests that never close their session would otherwise leave the generated extension behind.
afterEach(async () => {
  await Promise.all(
    spawnedLaunches.splice(0).map(({ argv }) => {
      const extensionPath = argv[argv.indexOf("--extension") + 1];
      return extensionPath
        ? rm(path.dirname(extensionPath), { recursive: true, force: true })
        : undefined;
    }),
  );
});

function createRuntime(
  child: OmpChild,
  launches: OmpRuntimeLaunch[] = [],
  options?: { requestTimeoutMs?: number },
): OmpCliRuntime {
  return new OmpCliRuntime({
    logger: pino({ level: "silent" }),
    command: ["omp"],
    commandsRpcName: "get_available_commands",
    requestTimeoutMs: options?.requestTimeoutMs,
    spawnProcess: (launch) => {
      launches.push(launch);
      spawnedLaunches.push(launch);
      return child;
    },
  });
}

function onOmpCommand(child: OmpChild, handler: (command: Record<string, unknown>) => void): void {
  let buffer = "";
  child.stdin.on("data", (chunk) => {
    buffer += chunk.toString();
    for (;;) {
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) break;
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      handler(JSON.parse(line) as Record<string, unknown>);
    }
  });
}

function onTestCommand(child: OmpChild, handler: (command: Record<string, unknown>) => void): void {
  onOmpCommand(child, (command) => {
    if (command.type !== "set_event_filter" || command.id !== startupEventFilterIds.get(child)) {
      handler(command);
    }
  });
}

function replyToCommands(
  child: OmpChild,
  handler: (command: Record<string, unknown>) => unknown,
): void {
  onTestCommand(child, (command) => {
    const result = handler(command);
    child.stdout.write(
      `${JSON.stringify({
        id: command.id,
        type: "response",
        command: command.type,
        success: true,
        data: result,
      })}\n`,
    );
  });
}

function capturePendingCommand(child: OmpChild, type: string): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    onTestCommand(child, (command) => {
      if (command.type === type) resolve(command);
    });
  });
}

/** Kill the child the moment it receives `type`, so the request is in flight when it dies. */
function exitOnCommand(child: OmpChild, type: string): void {
  onTestCommand(child, (command) => {
    if (command.type === type) {
      child.emit("exit", 1, null);
    }
  });
}

function withoutRequestId(command: Record<string, unknown>): Record<string, unknown> {
  const { id: _id, ...rest } = command;
  return rest;
}

/** An OMP with skills on disk, which it lists as it read them last. */
function startOmpWithSkills(omp: { refreshes: boolean; confirmation: string }) {
  const child = createOmpChild();
  const write = (frame: unknown) => child.stdout.write(`${JSON.stringify(frame)}\n`);
  const onDisk: string[] = [];
  let known: string[] = [];
  onTestCommand(child, ({ id, type, message }) => {
    const reply = (response: Record<string, unknown>) =>
      write({ id, type: "response", command: type, success: true, ...response });
    if (type === "refresh_commands" && !omp.refreshes) {
      reply({ success: false, error: "Unknown command: refresh_commands" });
      return;
    }
    if (type === "refresh_commands" || message === "/reload-plugins") known = [...onDisk];
    if (type === "prompt") {
      write({ type: "command_output", text: omp.confirmation });
      reply({ data: { agentInvoked: false } });
      return;
    }
    const skills = known.map((name) => ({ name, source: "skill" }));
    reply({ data: { commands: [{ name: "reload-plugins", source: "builtin" }, ...skills] } });
  });
  return { child, onDisk, say: (text: string) => write({ type: "command_output", text }) };
}

test("rule: opening the / menu finds new skills on any OMP and writes nothing in the chat", async () => {
  // What an OMP can do: answer a refresh request, or only run its own /reload-plugins, whose
  // confirmation line has other words in each release.
  const release = record({
    refreshes: constantFrom(true, false, false, false),
    confirmation: oneof(
      constantFrom("Plugins reloaded.", "Reloaded plugin skills and slash commands.", "Xong 🏁"),
      string({ minLength: 1 }),
    ),
  });
  const step = oneof(
    record({ do: constantFrom("install a skill" as const, "open the menu" as const) }),
    record({
      do: constant("run a command" as const),
      output: oneof(constantFrom("Plugins reloaded.", "Session saved."), string({ minLength: 1 })),
    }),
  );
  await assertProperty(
    asyncProperty(release, array(step, { maxLength: 8 }), async (omp, steps) => {
      const { child, onDisk, say } = startOmpWithSkills(omp);
      const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });
      const chat: unknown[] = [];
      session.onEvent((event) => {
        if (event.type === "command_output") chat.push(event.text);
      });
      const expected: string[] = [];
      for (const action of [...steps, { do: "open the menu" as const }]) {
        if (action.do === "install a skill") onDisk.push(`skill-${onDisk.length}`);
        else if (action.do === "run a command") {
          say(action.output);
          expected.push(action.output);
        } else {
          const names = (await session.refreshCommands()).map((command) => command.name);
          expect(names).toEqual(["reload-plugins", ...onDisk]);
        }
      }
      expect(chat).toEqual(expected);
      await session.close();
    }),
  );
});

describe("OMP CLI runtime", () => {
  test("starts OMP behind the session's launch wrap and negotiates through the wrap", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "omp-launch-wrap-"));
    try {
      const fakeOmp = path.join(root, "fake-omp.mjs");
      await writeFile(
        fakeOmp,
        [
          'import { createInterface } from "node:readline";',
          'const ready = { type: "ready", protocolVersion: 1, supportedProtocolVersions: [1], maxFrameBytes: 1048576, maxReassembledFrameBytes: 67108864 };',
          'process.stdout.write(JSON.stringify(ready) + "\\n");',
          'createInterface({ input: process.stdin }).on("line", (line) => {',
          "  const { id, type } = JSON.parse(line);",
          '  process.stdout.write(JSON.stringify({ id, type: "response", command: type, success: true }) + "\\n");',
          "});",
          "",
        ].join("\n"),
      );
      const launcher = path.join(root, "launcher.mjs");
      await writeFile(
        launcher,
        [
          'import { spawn } from "node:child_process";',
          'import { writeFileSync } from "node:fs";',
          "const [command, ...args] = process.argv.slice(2);",
          'writeFileSync(new URL("./wrapped.json", import.meta.url), JSON.stringify([command, ...args]));',
          'const child = spawn(command, args, { stdio: "inherit" });',
          'child.on("exit", (code) => process.exit(code ?? 1));',
          "",
        ].join("\n"),
      );
      const runtime = new OmpCliRuntime({
        logger: pino({ level: "silent" }),
        command: [process.execPath, fakeOmp],
      });

      const session = await runtime.startSession({
        cwd: root,
        wrap: [process.execPath, launcher],
      });
      try {
        expect(
          JSON.parse(await readFile(path.join(root, "wrapped.json"), "utf8")).slice(0, 2),
        ).toEqual([process.execPath, fakeOmp]);
      } finally {
        await session.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test.runIf(process.platform !== "win32")(
    "graceful close signals only the OMP session process and leaves shared descendants alive",
    async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "omp-graceful-close-"));
      const descendantPidPath = path.join(root, "descendant.pid");
      const fakeOmp = path.join(root, "fake-omp.mjs");
      await writeFile(
        fakeOmp,
        [
          'import { spawn } from "node:child_process";',
          'import { writeFileSync } from "node:fs";',
          'import { createInterface } from "node:readline";',
          'const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { stdio: "ignore" });',
          `writeFileSync(${JSON.stringify(descendantPidPath)}, String(descendant.pid));`,
          'process.on("SIGTERM", () => process.exit(0));',
          'const ready = { type: "ready", protocolVersion: 1, supportedProtocolVersions: [1], maxFrameBytes: 1048576, maxReassembledFrameBytes: 67108864 };',
          'process.stdout.write(JSON.stringify(ready) + "\\n");',
          // Answers the event filter Paseo sets at startup, as OMP 18.3.1+ does.
          'createInterface({ input: process.stdin }).on("line", (line) => {',
          "  const { id, type } = JSON.parse(line);",
          '  process.stdout.write(JSON.stringify({ id, type: "response", command: type, success: true }) + "\\n");',
          "});",
          "setInterval(() => {}, 1000);",
          "",
        ].join("\n"),
      );
      const runtime = new OmpCliRuntime({
        logger: pino({ level: "silent" }),
        command: [process.execPath, fakeOmp],
      });
      let descendantPid: number | null = null;
      try {
        const session = await runtime.startSession({ cwd: root });
        await vi.waitFor(async () => {
          let raw = "";
          try {
            raw = await readFile(descendantPidPath, "utf8");
          } catch {
            // The fixture writes the pid once its descendant is running.
          }
          const pid = Number.parseInt(raw, 10);
          expect(Number.isInteger(pid) && pid > 0).toBe(true);
          descendantPid = pid;
        });
        await session.close();
        // Real OS signals: give a tree-scoped graceful signal time to reach the descendant.
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 200);
        await promise;
        expect(() => process.kill(descendantPid!, 0)).not.toThrow();
      } finally {
        if (descendantPid) {
          try {
            process.kill(descendantPid, "SIGKILL");
          } catch {
            // Ignore cleanup races.
          }
        }
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  test("steer waits for OMP's response and surfaces rejection", async () => {
    const child = createOmpChild();
    let pending: Record<string, unknown> | null = null;
    onTestCommand(child, (command) => {
      if (command.type === "steer") pending = command;
    });
    const launches: OmpRuntimeLaunch[] = [];
    const session = await createRuntime(child, launches).startSession({
      cwd: "/workspace/project",
      env: { HOME: "/fixture/omp-home" },
    });
    expect(session.environment).toBe(launches[0]?.env);
    expect(session.environment?.HOME).toBe("/fixture/omp-home");
    const result = session.steer("change direction");
    await new Promise((resolve) => setImmediate(resolve));
    expect(pending).toMatchObject({ type: "steer", message: "change direction" });
    child.stdout.write(
      `${JSON.stringify({ id: pending!.id, type: "response", command: "steer", success: false, error: "rejected" })}\n`,
    );
    await expect(result).rejects.toThrow("rejected");
    await session.close();
  });
  test("launches OMP with the background work extension and removes it on close", async () => {
    const child = createOmpChild();
    const launches: OmpRuntimeLaunch[] = [];
    const session = await createRuntime(child, launches).startSession({
      cwd: "/workspace/project",
      extraArgs: ["--approval-mode", "write"],
    });
    const argv = launches[0]?.argv ?? [];
    const extensionPath = argv[argv.indexOf("--extension") + 1];
    expect(argv.slice(-6, -2)).toEqual(["--approval-mode", "write", "--extension", extensionPath]);
    await expect(access(extensionPath!)).resolves.toBeUndefined();

    await session.close();
    await expect(access(extensionPath!)).rejects.toThrow();
  });

  test("launches OMP with goals continuing over RPC and the shell trace off", async () => {
    const launches: OmpRuntimeLaunch[] = [];
    const session = await createRuntime(createOmpChild(), launches).startSession({
      cwd: "/workspace/project",
    });

    const { argv } = launches[0];
    const overlay = await readFile(argv[argv.indexOf("--config") + 1], "utf8");
    expect(parseYaml(overlay)).toEqual({
      goal: { continuationModes: ["interactive", "rpc"] },
      display: { shellVisualization: false },
    });

    await session.close();
  });

  test("does not start OMP when the start was aborted before the extension was written", async () => {
    const child = createOmpChild();
    const launches: OmpRuntimeLaunch[] = [];
    const controller = new AbortController();
    controller.abort(new Error("daemon shutting down"));

    await expect(
      createRuntime(child, launches).startSession({
        cwd: "/workspace/project",
        signal: controller.signal,
      }),
    ).rejects.toThrow("daemon shutting down");
    expect(launches).toEqual([]);
  });

  test("sends the prompt streamingBehavior only when one is given", async () => {
    const child = createOmpChild();
    const session = await createRuntime(child, []).startSession({ cwd: "/workspace/project" });

    for (const streamingBehavior of ["followUp", undefined] as const) {
      const pending = capturePendingCommand(child, "prompt");
      const result = session.prompt({ message: "after this, update the docs", streamingBehavior });
      const command = await pending;
      expect(withoutRequestId(command)).toEqual({
        type: "prompt",
        message: "after this, update the docs",
        ...(streamingBehavior ? { streamingBehavior } : {}),
      });
      child.stdout.write(
        `${JSON.stringify({ id: command.id, type: "response", command: "prompt", success: true })}\n`,
      );
      await result;
    }
    await session.close();
  });
  test("uses the configured RPC timeout and attributes the pending phase", async () => {
    vi.useFakeTimers();
    const child = createOmpChild();
    const session = await createRuntime(child, [], { requestTimeoutMs: 100 }).startSession({
      cwd: "/workspace/project",
    });

    try {
      const state = session.getState();
      const rejection = expect(state).rejects.toThrow(
        "OMP RPC request timed out phase=get_state elapsedMs=100 timeoutMs=100",
      );
      await vi.advanceTimersByTimeAsync(100);
      await rejection;
    } finally {
      vi.useRealTimers();
      await session.close();
    }
  });

  test("validates session state with the documented queued message count", async () => {
    const child = createOmpChild();
    replyToCommands(child, () => ({
      model: null,
      thinkingLevel: "medium",
      isStreaming: false,
      isCompacting: false,
      sessionId: "session-1",
      messageCount: 3,
      queuedMessageCount: 1,
    }));
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.getState()).resolves.toMatchObject({
      sessionId: "session-1",
      messageCount: 3,
      queuedMessageCount: 1,
    });
  });

  test("reads persistent thinking from OMP 19.6 session state", async () => {
    const child = createOmpChild();
    replyToCommands(child, () => ({
      model: { provider: "openai-codex", id: "gpt-6.3-astra" },
      thinkingLevel: "persistent",
      isStreaming: false,
      isCompacting: false,
      sessionId: "session-1",
      messageCount: 0,
      queuedMessageCount: 0,
    }));
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.getState()).resolves.toMatchObject({ thinkingLevel: "persistent" });
  });

  test("accepts session state without thinkingLevel for non-reasoning models", async () => {
    const child = createOmpChild();
    // Models like cursor-grok-4.5-high-fast encode effort in the model ID, so
    // OMP marks them reasoning: false and omits thinkingLevel from get_state.
    replyToCommands(child, () => ({
      model: null,
      isStreaming: false,
      isCompacting: false,
      sessionId: "session-1",
      messageCount: 0,
      queuedMessageCount: 0,
    }));
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.getState()).resolves.toMatchObject({ sessionId: "session-1" });
  });

  test("rejects malformed RPC results instead of trusting transport data", async () => {
    const child = createOmpChild();
    replyToCommands(child, () => ({
      thinkingLevel: "medium",
      isStreaming: "no",
      isCompacting: false,
      sessionId: "session-1",
      messageCount: 0,
      queuedMessageCount: 0,
    }));
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.getState()).rejects.toThrow();
  });

  test("emits validated known events and drops unknown frames", async () => {
    const child = createOmpChild();
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });
    const eventTypes: string[] = [];
    session.onEvent((event) => eventTypes.push(event.type));

    child.stdout.write(`${JSON.stringify({ type: "future_control", enabled: true })}\n`);
    child.stdout.write(`${JSON.stringify({ type: "notice", level: "info", message: "ready" })}\n`);

    expect(eventTypes).toEqual(["notice"]);
  });

  test("emits agent_end for a run that contains an OMP developer message", async () => {
    const child = createOmpChild();
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });
    const eventTypes: string[] = [];
    session.onEvent((event) => eventTypes.push(event.type));

    // OMP 18.5 injects a developer reminder mid-run when a tool call matches a rule.
    const reminder = {
      role: "developer",
      content: [
        { type: "text", text: '<system-reminder reason="rule_violation">…</system-reminder>' },
      ],
      attribution: "agent",
      timestamp: 2,
    };
    child.stdout.write(`${JSON.stringify({ type: "message_end", message: reminder })}\n`);
    child.stdout.write(
      `${JSON.stringify({
        type: "agent_end",
        messages: [
          { role: "user", content: [{ type: "text", text: "Write tiny.ts" }], timestamp: 1 },
          reminder,
          {
            role: "assistant",
            content: [{ type: "text", text: "Done" }],
            stopReason: "stop",
            timestamp: 3,
          },
        ],
      })}\n`,
    );

    expect(eventTypes).toEqual(["message_end", "agent_end"]);
  });

  test("emits agent_end for a run that contains every OMP message role Paseo does not render", async () => {
    const child = createOmpChild();
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });
    const eventTypes: string[] = [];
    session.onEvent((event) => eventTypes.push(event.type));

    // A prompt that @-mentions a file makes OMP add a fileMention message to the run.
    const fileMention = {
      role: "fileMention",
      files: [{ path: "notes.md", content: "# Notes\n", lineCount: 1 }],
      timestamp: 2,
    };
    child.stdout.write(`${JSON.stringify({ type: "message_end", message: fileMention })}\n`);
    child.stdout.write(
      `${JSON.stringify({
        type: "agent_end",
        messages: [
          { role: "user", content: [{ type: "text", text: "Read @notes.md" }], timestamp: 1 },
          fileMention,
          {
            role: "pythonExecution",
            code: "print(1)",
            output: "1\n",
            cancelled: false,
            truncated: false,
            timestamp: 3,
          },
          {
            role: "hookMessage",
            customType: "hook",
            content: "hook output",
            display: false,
            timestamp: 4,
          },
          { role: "branchSummary", summary: "Earlier branch", fromId: "entry-1", timestamp: 5 },
          {
            role: "compactionSummary",
            summary: "Earlier turns",
            tokensBefore: 1000,
            timestamp: 6,
          },
          {
            role: "assistant",
            content: [{ type: "text", text: "Done" }],
            stopReason: "stop",
            timestamp: 7,
          },
        ],
      })}\n`,
    );

    expect(eventTypes).toEqual(["message_end", "agent_end"]);
  });

  test("lists commands through get_available_commands", async () => {
    const child = createOmpChild();
    const commandTypes: string[] = [];
    replyToCommands(child, (command) => {
      commandTypes.push(String(command.type));
      return {
        commands: [
          { name: "prewalk", description: "Prewalk at the next action", source: "builtin" },
        ],
      };
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.getCommands()).resolves.toEqual([
      {
        name: "prewalk",
        description: "Prewalk at the next action",
        source: "builtin",
      },
    ]);
    expect(commandTypes).toEqual(["get_available_commands"]);
  });

  test("refreshes commands through refresh_commands", async () => {
    const child = createOmpChild();
    const commandTypes: string[] = [];
    replyToCommands(child, (command) => {
      commandTypes.push(String(command.type));
      return { commands: [{ name: "deploy", description: "Deploy the app", source: "skill" }] };
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.refreshCommands()).resolves.toEqual([
      { name: "deploy", description: "Deploy the app", source: "skill" },
    ]);
    expect(commandTypes).toEqual(["refresh_commands"]);
  });

  test("lists known commands when OMP does not support refresh_commands", async () => {
    const child = createOmpChild();
    const commandTypes: string[] = [];
    onTestCommand(child, (command) => {
      commandTypes.push(String(command.type));
      const response =
        command.type === "refresh_commands"
          ? { success: false, error: "Unknown command: refresh_commands" }
          : { success: true, data: { commands: [{ name: "review", source: "skill" }] } };
      child.stdout.write(
        `${JSON.stringify({ id: command.id, type: "response", command: command.type, ...response })}\n`,
      );
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.refreshCommands()).resolves.toEqual([{ name: "review", source: "skill" }]);
    await expect(session.refreshCommands()).resolves.toEqual([{ name: "review", source: "skill" }]);
    expect(commandTypes).toEqual([
      "refresh_commands",
      "get_available_commands",
      "get_available_commands",
    ]);
  });

  test.each([
    ["OMP before 19.x", "Plugins reloaded."],
    [
      "OMP 19.x",
      "Reloaded plugin skills and slash commands. Extension hooks and tools are unchanged; restart omp to apply their changes.",
    ],
  ])(
    "rediscovers commands through a silent /reload-plugins on %s",
    async (_version, reloadText) => {
      const child = createOmpChild();
      const requests: string[] = [];
      let reloaded = false;
      const reply = (id: unknown, command: unknown, response: Record<string, unknown>) =>
        child.stdout.write(`${JSON.stringify({ id, type: "response", command, ...response })}\n`);
      onTestCommand(child, (command) => {
        requests.push(
          command.type === "prompt" ? `prompt ${command.message}` : String(command.type),
        );
        if (command.type === "refresh_commands") {
          reply(command.id, command.type, {
            success: false,
            error: "Unknown command: refresh_commands",
          });
          return;
        }
        if (command.type === "prompt") {
          reloaded = true;
          child.stdout.write(`${JSON.stringify({ type: "command_output", text: reloadText })}\n`);
          reply(command.id, command.type, { success: true, data: { agentInvoked: false } });
          return;
        }
        const commands = [{ name: "reload-plugins", source: "builtin" }];
        if (reloaded) commands.push({ name: "skill:deploy", source: "skill" });
        reply(command.id, command.type, { success: true, data: { commands } });
      });
      const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });
      const events: unknown[] = [];
      session.onEvent((event) => events.push(event));

      await expect(session.refreshCommands()).resolves.toEqual([
        { name: "reload-plugins", source: "builtin" },
        { name: "skill:deploy", source: "skill" },
      ]);
      expect(requests).toEqual([
        "refresh_commands",
        "get_available_commands",
        "prompt /reload-plugins",
        "get_available_commands",
      ]);
      expect(events).toEqual([]);

      // The user's own /reload-plugins runs outside the silent window, so its output shows.
      await session.prompt({ message: "/reload-plugins" });
      expect(events).toEqual([{ type: "command_output", text: reloadText }]);
    },
  );

  test("drops only the silent reload's own output, not a second command_output in the window", async () => {
    const child = createOmpChild();
    onTestCommand(child, (command) => {
      const reply = (response: Record<string, unknown>) =>
        child.stdout.write(
          `${JSON.stringify({ id: command.id, type: "response", command: command.type, ...response })}\n`,
        );
      if (command.type === "refresh_commands") {
        reply({ success: false, error: "Unknown command: refresh_commands" });
        return;
      }
      if (command.type === "prompt") {
        child.stdout.write(
          `${JSON.stringify({ type: "command_output", text: "Plugins reloaded." })}\n`,
        );
        child.stdout.write(
          `${JSON.stringify({ type: "command_output", text: "Session saved." })}\n`,
        );
        reply({ success: true, data: { agentInvoked: false } });
        return;
      }
      reply({ success: true, data: { commands: [{ name: "reload-plugins", source: "builtin" }] } });
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });
    const events: unknown[] = [];
    session.onEvent((event) => events.push(event));

    await session.refreshCommands();

    expect(events).toEqual([{ type: "command_output", text: "Session saved." }]);
  });

  test("surfaces refresh_commands failures other than an unknown command", async () => {
    const child = createOmpChild();
    onTestCommand(child, (command) => {
      child.stdout.write(
        `${JSON.stringify({ id: command.id, type: "response", command: command.type, success: false, error: "discovery failed" })}\n`,
      );
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.refreshCommands()).rejects.toThrow("discovery failed");
  });

  test("accepts model catalogs with null maxTokens from newer OMP binaries", async () => {
    const child = createOmpChild();
    replyToCommands(child, () => ({
      models: [
        {
          provider: "openai-codex",
          id: "gpt-5.6-sol",
          name: "gpt-5.6-sol",
          maxTokens: null,
        },
      ],
    }));
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.getAvailableModels()).resolves.toEqual([
      expect.objectContaining({
        provider: "openai-codex",
        id: "gpt-5.6-sol",
        maxTokens: null,
      }),
    ]);
  });

  test("accepts model catalogs with null contextWindow from NVIDIA", async () => {
    const child = createOmpChild();
    replyToCommands(child, () => ({
      models: [
        {
          provider: "nvidia",
          id: "minimaxai/minimax-m3",
          name: "MiniMax-M3",
          contextWindow: null,
        },
        {
          provider: "zai",
          id: "glm-5.2",
          name: "GLM-5.2",
          contextWindow: 131_072,
        },
      ],
    }));
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.getAvailableModels()).resolves.toEqual([
      expect.objectContaining({
        provider: "nvidia",
        id: "minimaxai/minimax-m3",
        contextWindow: null,
      }),
      expect.objectContaining({
        provider: "zai",
        id: "glm-5.2",
        contextWindow: 131_072,
      }),
    ]);
  });

  test("wraps OMP subagent RPC commands", async () => {
    const child = createOmpChild();
    const commands: Record<string, unknown>[] = [];
    replyToCommands(child, (command) => {
      commands.push(command);
      return undefined;
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await session.setSubagentSubscription("events");

    expect(commands.map(withoutRequestId)).toEqual([
      { type: "set_subagent_subscription", level: "events" },
    ]);
  });

  test("wraps OMP event filter RPC commands", async () => {
    const child = createOmpChild();
    const commands: Record<string, unknown>[] = [];
    replyToCommands(child, (command) => {
      commands.push(command);
      if (command.type === "set_event_filter") return { events: null, messageUpdates: "delta" };
      return undefined;
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(
      session.setEventFilter({ events: null, messageUpdates: "delta" }),
    ).resolves.toEqual({
      events: null,
      messageUpdates: "delta",
    });

    expect(commands.map(withoutRequestId)).toEqual([
      { type: "set_event_filter", events: null, messageUpdates: "delta" },
    ]);
  });

  test("compact waits beyond the control-plane timeout for a late response", async () => {
    vi.useFakeTimers();
    const child = createOmpChild();
    const pending = capturePendingCommand(child, "compact");
    const session = await createRuntime(child, [], { requestTimeoutMs: 100 }).startSession({
      cwd: "/workspace/project",
    });
    try {
      const compact = session.compact("focus on tests");
      const command = await pending;
      await vi.advanceTimersByTimeAsync(101);
      child.stdout.write(
        `${JSON.stringify({ id: command.id, type: "response", command: "compact", success: true, data: { tokensBefore: 120_000 } })}\n`,
      );
      await expect(compact).resolves.toEqual({ tokensBefore: 120_000 });
    } finally {
      vi.useRealTimers();
      await session.close();
    }
  });

  test("accepts the empty prompt acknowledgement emitted by OMP 17", async () => {
    const child = createOmpChild();
    replyToCommands(child, () => undefined);
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    // req_1 is the startup event filter.
    await expect(session.prompt({ message: "hello" })).resolves.toEqual({ requestId: "req_2" });
  });

  test("reports OMP 18.3's late prompt rejection as a failed prompt result", async () => {
    const child = createOmpChild();
    onTestCommand(child, (command) => {
      if (command.type !== "prompt") return;
      const response = { id: command.id, type: "response", command: "prompt" };
      const rejection = { ...response, success: false, error: "No API key found for anthropic." };
      child.stdout.write(
        `${JSON.stringify({ ...response, success: true })}\n${JSON.stringify(rejection)}\n`,
      );
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });
    const events: unknown[] = [];
    session.onEvent((event) => events.push(event));

    await expect(session.prompt({ message: "hello" })).resolves.toEqual({ requestId: "req_2" });

    expect(events).toContainEqual({
      type: "prompt_result",
      id: "req_2",
      agentInvoked: false,
      status: "error",
      error: { message: "No API key found for anthropic." },
    });
  });

  test("negotiates RPC protocol v2 when OMP advertises it", async () => {
    const child = createOmpChild({ supportedProtocolVersions: [1, 2] });
    const commands: Record<string, unknown>[] = [];
    replyToCommands(child, (command) => {
      commands.push(command);
      if (command.type === "negotiate_protocol") {
        return { protocolVersion: command.protocolVersion };
      }
      if (command.type === "get_available_models") {
        return {
          models: [{ provider: "opencode-go", id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
        };
      }
      return undefined;
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    await expect(session.getAvailableModels()).resolves.toEqual([
      expect.objectContaining({ provider: "opencode-go", id: "deepseek-v4-flash" }),
    ]);
    expect(commands.map(withoutRequestId)).toContainEqual({
      type: "negotiate_protocol",
      protocolVersion: 2,
    });
  });

  test("stays on protocol v1 when OMP advertises incompatible framing limits", async () => {
    const child = createOmpChild({
      supportedProtocolVersions: [1, 2],
      maxFrameBytes: 512 * 1024,
    });
    const commands: Record<string, unknown>[] = [];
    replyToCommands(child, (command) => {
      commands.push(command);
      return { models: [] };
    });

    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });
    await session.getAvailableModels();

    expect(commands.map(withoutRequestId)).toEqual([{ type: "get_available_models" }]);
    await session.close();
  });

  test("rejects startup when OMP exits before advertising readiness", async () => {
    const child = createOmpChild({ emitReady: false });
    const launches: OmpRuntimeLaunch[] = [];
    const startup = createRuntime(child, launches).startSession({ cwd: "/workspace/project" });
    await vi.waitFor(() => expect(launches).toHaveLength(1));

    child.stderr.write("startup exploded");
    child.emit("exit", 7, null);

    await expect(startup).rejects.toThrow("startup exploded");
  });

  test("rejects startup when OMP exits during protocol negotiation", async () => {
    const child = createOmpChild({ supportedProtocolVersions: [1, 2] });
    child.stdin.on("data", () => {
      child.stderr.write("negotiation exploded");
      child.emit("exit", 8, null);
    });

    await expect(createRuntime(child).startSession({ cwd: "/workspace/project" })).rejects.toThrow(
      "negotiation exploded",
    );
  });

  test("reassembles chunked protocol v2 responses for large payloads", async () => {
    const child = createOmpChild({ supportedProtocolVersions: [1, 2] });
    const models = Array.from({ length: 2_000 }, (_, index) => ({
      provider: "p",
      id: `model-${index}`,
      name: `model-${index}-${"x".repeat(512)}`,
    }));
    let buffer = "";
    child.stdin.on("data", (chunk) => {
      buffer += chunk.toString();
      for (;;) {
        const newlineIndex = buffer.indexOf("\n");
        if (newlineIndex === -1) break;
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        const command = JSON.parse(line) as Record<string, unknown>;
        if (command.type === "negotiate_protocol") {
          child.stdout.write(
            `${JSON.stringify({
              id: command.id,
              type: "response",
              command: command.type,
              success: true,
              data: { protocolVersion: 2 },
            })}\n`,
          );
          continue;
        }
        if (command.type === "get_available_models") {
          // Emit a logical response larger than the 1 MiB protocol-v1 cap as a
          // chunked (protocol v2) frame sequence, like real OMP does.
          const logical = JSON.stringify({
            id: command.id,
            type: "response",
            command: command.type,
            success: true,
            data: { models },
          });
          const bytes = Buffer.from(logical, "utf8");
          expect(bytes.byteLength).toBeGreaterThan(1024 * 1024);
          const chunkPayload = 256 * 1024;
          const count = Math.ceil(bytes.length / chunkPayload);
          for (let index = 0; index < count; index++) {
            child.stdout.write(
              `${JSON.stringify({
                type: "rpc_chunk",
                chunkId: "c1",
                index,
                count,
                byteLength: bytes.length,
                data: bytes
                  .subarray(index * chunkPayload, (index + 1) * chunkPayload)
                  .toString("base64"),
              })}\n`,
            );
          }
        }
      }
    });
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    const result = await session.getAvailableModels();
    expect(result).toHaveLength(2_000);
    expect(result[0]).toEqual(expect.objectContaining({ id: "model-0" }));
  });

  // A dead runtime owns no turn, so aborting it is already satisfied. Rejecting here
  // makes AgentManager treat the interrupt as unacknowledged and refuse the stop, which
  // pins the agent at `running` until the daemon restarts. See issue #3749.
  test("abort resolves once the OMP process has exited", async () => {
    const child = createOmpChild();
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });

    const environment = session.environment;
    child.emit("exit", 1, null);
    expect(session.environment).toBe(environment);
    expect(environment).toBeDefined();

    await expect(session.abort()).resolves.toBeUndefined();
  });

  test("abort without Stop ownership preserves the configured RPC timeout", async () => {
    vi.useFakeTimers();
    const child = createOmpChild();
    const session = await createRuntime(child, [], { requestTimeoutMs: 100 }).startSession({
      cwd: "/workspace/project",
    });
    try {
      const result = expect(session.abort()).rejects.toThrow(
        "phase=abort elapsedMs=100 timeoutMs=100",
      );
      await vi.advanceTimersByTimeAsync(100);
      await result;
    } finally {
      vi.useRealTimers();
      await session.close();
    }
  });

  test("abort resolves when the OMP process exits while the abort is in flight", async () => {
    const child = createOmpChild();
    const session = await createRuntime(child).startSession({ cwd: "/workspace/project" });
    exitOnCommand(child, "abort");

    await expect(session.abort()).resolves.toBeUndefined();
  });
});
