import { describe, expect, onTestFinished, test, vi } from "vitest";
import { setImmediate as waitForImmediate, setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import type { PaseoToolCatalog } from "../../tools/types.js";
import type { OmpAgentMessage, OmpSessionStats } from "./rpc-types.js";
import type { OmpNoTurnScheduler, OmpProviderIdleScheduler } from "./agent.js";
import type { OmpUsagePollScheduler } from "./usage-poller.js";
import { resolveOmpProviderOptions } from "./provider-config.js";
import {
  OMP_HANDLED_EVENT_TYPES,
  OmpRuntimeEventSchema,
  OmpSessionStateSchema,
} from "./rpc-types.js";
import { OmpHarness } from "./test-utils/omp-harness.js";
import { AgentManager } from "../../agent-manager.js";
import { TestAgentStorage as AgentStorage } from "../../../test-utils/agent-storage.js";
import { OmpAgentClient } from "./agent.js";
import { ForkHandleRefusedError } from "../../fork-handle.js";
import { FakeOmp } from "./test-utils/fake-omp.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { isolatePaseoHome } from "../../../../test-utils/isolated-paseo-home.js";

isolatePaseoHome();

const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

const TURN_LIFECYCLE_EVENTS = new Set<AgentStreamEvent["type"]>([
  "turn_started",
  "turn_completed",
  "turn_failed",
  "turn_canceled",
]);

function isTurnLifecycle(type: AgentStreamEvent["type"]): boolean {
  return TURN_LIFECYCLE_EVENTS.has(type);
}

// What OMP reports for a turn the user stopped: an error message on a terminal
// response whose stop reason says the request was aborted.
const ABORTED_TERMINAL_RESPONSE: OmpAgentMessage = {
  role: "assistant",
  content: [],
  provider: "ai-harness-omp",
  model: "glm-5.3-flash-high",
  responseId: "chatcmpl-aborted",
  stopReason: "aborted",
  errorMessage: "Interrupted by user",
};

test("exposes the OMP Fast setting before the first prompt", async () => {
  const runtime = new FakeOmp();
  runtime.queueSessionSetup((session) => {
    session.state = { ...session.state, fastModeEnabled: false, fastModeActive: false };
  });
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  const config = { provider: "omp", cwd: process.cwd(), model: "openai-codex/gpt-5.6-sol" };

  const draft = await client.listControls(config);
  expect(draft.controls[0]).toEqual({
    type: "toggle",
    key: "fast_mode",
    label: "Fast",
    icon: "zap",
  });
  expect(draft.controls.map((control) => control.key)).toEqual(["fast_mode", "output_style"]);
  expect(draft.options).toEqual({ fast_mode: false });
  expect(runtime.recordedLaunches[0]).toMatchObject({ model: config.model, noSession: true });
  expect(runtime.latestSession().prompts).toEqual([]);
  expect(runtime.latestSession().closed).toBe(true);

  runtime.queueSessionSetup((session) => {
    session.fastModeResult = { enabled: true, active: true };
  });
  const session = await client.createSession({
    ...config,
    providerOptions: { ...draft.options, fast_mode: true },
  });
  onTestFinished(() => session.close());
  expect(runtime.latestSession().setFastModeRequests).toEqual([true]);
  expect(session.controls).toEqual(draft.controls);
});

test("keeps the draft Fast control hidden when OMP does not report Fast state", async () => {
  const runtime = new FakeOmp();
  runtime.queueSessionSetup((session) => {
    delete session.state.fastModeEnabled;
    delete session.state.fastModeActive;
  });
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

  const draft = await client.listControls({ provider: "omp", cwd: process.cwd() });
  expect(draft.controls.map((control) => control.key)).toEqual(["output_style"]);
  expect(draft.options).toEqual({});
  expect(runtime.latestSession().closed).toBe(true);
});

test("an idle follow-up is submitted as a prompt so OMP can start a turn", async () => {
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  const session = await client.createSession({ provider: "omp", cwd: process.cwd() });
  onTestFinished(() => session.close());
  const handler = session.tryHandleOutOfBand?.("/follow-up check the build");
  expect(handler).not.toBeNull();
  await handler!.run({ emit: () => {} });
  expect(runtime.latestSession().prompts).toEqual([
    { message: "check the build", imageCount: 0, streamingBehavior: "followUp" },
  ]);
});

describe("OMP forkSession", () => {
  const SOURCE = { provider: "omp", sessionId: "source", nativeHandle: "/sessions/source.jsonl" };

  test("forks the source file without opening it and cuts the copy before the given message", async () => {
    const runtime = new FakeOmp();
    runtime.queueSessionSetup((session) => {
      session.stats = { contextUsage: { tokens: 209_000, contextWindow: 100_000 } };
    });
    const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

    const forked = await client.forkSession(SOURCE, {
      cutBeforeMessageId: "entry-u2",
      cwd: process.cwd(),
    });

    expect(runtime.recordedLaunches).toHaveLength(1);
    expect(runtime.recordedLaunches[0]?.fork).toBe("/sessions/source.jsonl");
    expect(runtime.recordedLaunches[0]?.session).toBeUndefined();
    expect(runtime.latestSession().branchRequests).toEqual(["entry-u2"]);
    expect(forked.persistence.nativeHandle).toBe(
      "/sessions/source.jsonl.forked.cut-before-entry-u2",
    );
    expect(forked.persistence.sessionId).not.toBe(SOURCE.sessionId);
    expect(forked.contextWindowUsedTokens).toBe(209_000);
    expect(forked.contextWindowMaxTokens).toBe(100_000);
    expect(runtime.latestSession().closed).toBe(true);
  });

  test("without a cut it keeps the whole copied session", async () => {
    const runtime = new FakeOmp();
    const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

    const forked = await client.forkSession(SOURCE, {
      cutBeforeMessageId: null,
      cwd: process.cwd(),
    });

    expect(runtime.latestSession().branchRequests).toEqual([]);
    expect(forked.persistence.nativeHandle).toBe("/sessions/source.jsonl.forked");
    expect(forked.contextWindowUsedTokens).toBeUndefined();
  });
});

test("forks a session into a discardable copy beside it without touching the source", async () => {
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-omp-fork-"));
  const sourceFile = path.join(directory, "source.jsonl");
  const sourceJournal = `${JSON.stringify({ type: "session", id: "source-id", cwd: directory })}\n`;
  await writeFile(sourceFile, sourceJournal);
  await mkdir(path.join(directory, "source"));
  await writeFile(path.join(directory, "source", "0-Explore.jsonl"), "{}\n");
  const source = {
    provider: "omp",
    sessionId: "source-id",
    nativeHandle: sourceFile,
    metadata: { cwd: directory, modeId: "full" },
  };

  const fork = await client.forkNativeSession(source);

  const forkFile = path.join(directory, "fork_omp-session-1.jsonl");
  expect(fork.readOnlyModeId).toBe("ask");
  expect(fork.handle).toEqual({
    provider: "omp",
    sessionId: "omp-session-1",
    nativeHandle: forkFile,
    metadata: { ...source.metadata, forkSessionDir: directory },
  });
  expect(runtime.recordedLaunches[0]).toMatchObject({
    cwd: directory,
    extraArgs: ["--approval-mode", "always-ask", "--fork", sourceFile, "--session-dir", directory],
  });
  expect(runtime.latestSession().closed).toBe(true);
  expect((await readdir(directory)).sort()).toEqual([
    ".fork_omp-session-1.jsonl.lock.os",
    "fork_omp-session-1",
    "fork_omp-session-1.jsonl",
    "source",
    "source.jsonl",
  ]);

  const copy = await client.resumeSession(fork.handle, {
    internal: true,
    modeId: fork.readOnlyModeId,
  });
  await copy.close();
  expect(runtime.recordedLaunches[1]).toMatchObject({ session: forkFile, modeId: "ask" });

  await fork.discard();
  await fork.discard();
  expect((await readdir(directory)).sort()).toEqual(["source", "source.jsonl"]);
  expect(await readFile(sourceFile, "utf8")).toBe(sourceJournal);
  expect(await readdir(path.join(directory, "source"))).toEqual(["0-Explore.jsonl"]);
});

test("deletes a leftover OMP fork from its handle alone, and refuses a handle that is not one", async () => {
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-omp-fork-leftover-"));
  const sourceFile = path.join(directory, "source.jsonl");
  const sourceJournal = `${JSON.stringify({ type: "session", id: "source-id", cwd: directory })}\n`;
  await writeFile(sourceFile, sourceJournal);
  const fork = await client.forkNativeSession({
    provider: "omp",
    sessionId: "source-id",
    nativeHandle: sourceFile,
    metadata: { cwd: directory, modeId: "full" },
  });
  const before = (await readdir(directory)).sort();

  for (const bad of [
    { ...fork.handle, nativeHandle: sourceFile },
    { ...fork.handle, nativeHandle: `${directory}/../${path.basename(directory)}/x.jsonl` },
    { ...fork.handle, nativeHandle: "fork_omp-session-1.jsonl" },
    { ...fork.handle, nativeHandle: path.join(directory, "fork_omp-session-1.txt") },
    // The id only as a substring, not the `_<id>.jsonl` suffix OMP names its files with.
    { ...fork.handle, nativeHandle: path.join(directory, "omp-session-1-extra.jsonl") },
    { ...fork.handle, metadata: { ...fork.handle.metadata, forkSessionDir: "/elsewhere" } },
    { ...fork.handle, metadata: { cwd: directory, modeId: "full" } },
    { ...fork.handle, sessionId: "../omp-session-1" },
  ]) {
    await expect(client.discardNativeFork(bad)).rejects.toThrow(ForkHandleRefusedError);
  }
  expect((await readdir(directory)).sort()).toEqual(before);

  await client.discardNativeFork(fork.handle);
  await client.discardNativeFork(fork.handle);

  expect((await readdir(directory)).sort()).toEqual(["source.jsonl"]);
  expect(await readFile(sourceFile, "utf8")).toBe(sourceJournal);
});

test("OMP ready timeout defaults to 20 seconds and RPC timeout overrides both", () => {
  expect(resolveOmpProviderOptions({}).runtimeOptions).toMatchObject({
    readyTimeoutMs: 20_000,
    rpcTimeoutMs: 60_000,
  });
  expect(resolveOmpProviderOptions({ rpcTimeoutMs: 90_000 }).runtimeOptions).toMatchObject({
    readyTimeoutMs: 90_000,
    rpcTimeoutMs: 90_000,
  });
});

test("OMP import uses the runtime's custom agent directory without a configured sessionDir", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-omp-import-dir-"));
  const agentDir = path.join(root, "agent");
  const sessionFile = path.join(agentDir, "sessions", "project", "session.jsonl");
  await mkdir(path.dirname(sessionFile), { recursive: true });
  await writeFile(
    sessionFile,
    JSON.stringify({ type: "session", id: "custom-dir", cwd: root, timestamp: "2026-09-28" }),
  );
  const client = new OmpAgentClient({
    logger: createTestLogger(),
    runtime: new FakeOmp(),
    runtimeSettings: { env: { PI_CODING_AGENT_DIR: agentDir } },
  });

  expect(await client.listImportableSessions({ cwd: root })).toEqual([
    expect.objectContaining({ providerHandleId: sessionFile }),
  ]);
});
test.each([
  { profileArgs: ["--profile", "work"], usesProfileEnv: false },
  {
    profileArgs: ["--profile=work"],
    usesProfileEnv: false,
  },
  ...(process.platform === "win32"
    ? []
    : [{ profileArgs: ["--profile", "work"], usesProfileEnv: true }]),
])(
  "replays an OMP screenshot from the command-selected profile ($profileArgs, profile .env: $usesProfileEnv)",
  async ({ profileArgs, usesProfileEnv }) => {
    const configRoot = await mkdtemp(path.join(tmpdir(), "paseo-omp-profile-"));
    onTestFinished(() => rm(configRoot, { recursive: true, force: true }));
    const agentDir = path.join(configRoot, "profiles", "work", "agent");
    const sessionFile = path.join(agentDir, "sessions", "project", "session.jsonl");
    const png = Buffer.from(ONE_PIXEL_PNG, "base64");
    const hash = createHash("sha256").update(png).digest("hex");
    await mkdir(path.dirname(sessionFile), { recursive: true });
    const dataHome = path.join(configRoot, "data");
    const blobDirectory = usesProfileEnv
      ? path.join(dataHome, "omp", "profiles", "work", "blobs")
      : path.join(agentDir, "blobs");
    if (usesProfileEnv) {
      await writeFile(path.join(agentDir, "..", ".env"), `XDG_DATA_HOME="${dataHome}"\n`);
    }
    await mkdir(blobDirectory, { recursive: true });
    await writeFile(path.join(blobDirectory, hash), png);
    await writeFile(
      sessionFile,
      [
        { type: "session", id: "profile-session", cwd: configRoot },
        {
          type: "message",
          id: "capture",
          parentId: null,
          message: {
            role: "toolResult",
            toolCallId: "shot-1",
            toolName: "browser_screenshot",
            content: [{ type: "image", data: `blob:sha256:${hash}`, mimeType: "image/png" }],
          },
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n") + "\n",
    );
    const env = {
      PI_CONFIG_DIR: path.relative(homedir(), configRoot),
      OMP_PROFILE: "unrelated",
      XDG_DATA_HOME: usesProfileEnv ? "" : configRoot,
    };
    const command: [string, ...string[]] = ["omp", ...profileArgs];
    const client = new OmpAgentClient({
      logger: createTestLogger(),
      runtime: new FakeOmp(command),
      runtimeSettings: { command: { mode: "replace", argv: command }, env },
    });
    const config = {
      provider: "omp",
      cwd: configRoot,
      providerOptions: { sessionDir: path.dirname(sessionFile) },
    };
    const context = { config, storedConfig: config, launchContext: { env } };
    const imported = await client.importSession(
      { providerHandleId: sessionFile, cwd: configRoot },
      context,
    );
    onTestFinished(() => imported.session.close());
    const session = await client.resumeSession(
      imported.persistence,
      config,
      context.launchContext,
      { purpose: "history" },
    );
    onTestFinished(() => session.close());

    const items = [];
    for await (const event of session.streamHistory()) {
      if (event.type === "timeline") items.push(event.item);
    }
    for (const timeline of [imported.timeline.map(({ item }) => item), items]) {
      const screenshot = timeline.find((item) => item.type === "assistant_message");
      expect(screenshot?.text).toContain(`${hash}.png`);
      const url = screenshot?.text.match(/\(([^()]+)\)/)?.[1];
      if (!url) throw new Error("Missing screenshot URL");
      expect(await readFile(new URL(url))).toEqual(png);
    }
  },
);

test("OMP resumes a session whose recorded model was removed on OMP's default model", async () => {
  const { dir, file } = await writeSessionFile();
  const runtime = new FakeOmp();
  runtime.removeModel("9router/deepseek-v4-flash");
  runtime.recordSessionModel(file, "9router/deepseek-v4-flash");
  const defaultModelSetup = (session: { state: object }) => {
    session.state = { ...session.state, model: { provider: "openrouter", id: "fallback" } };
  };
  // The first start fails, then a probe reads OMP's default, then the resume retries on it.
  runtime.queueSessionSetup(defaultModelSetup);
  runtime.queueSessionSetup(defaultModelSetup);
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

  const session = await client.resumeSession({
    provider: "omp",
    sessionId: "omp-session-1",
    nativeHandle: file,
    metadata: { cwd: dir, model: "9router/deepseek-v4-flash" },
  });
  onTestFinished(() => session.close());

  expect(runtime.recordedLaunches.at(-1)?.model).toBe("openrouter/fallback");
  await expect(session.getRuntimeInfo()).resolves.toMatchObject({ model: "openrouter/fallback" });
  expect(session.describePersistence()?.metadata?.model).toBe("openrouter/fallback");
});

test("OMP resumes a session whose recorded model was removed on the requested model when it exists", async () => {
  const { dir, file } = await writeSessionFile();
  const runtime = new FakeOmp();
  runtime.removeModel("9router/deepseek-v4-flash");
  runtime.recordSessionModel(file, "9router/deepseek-v4-flash");
  runtime.queueSessionSetup((session) => {
    session.models = [{ provider: "openrouter", id: "requested" }];
  });
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

  const session = await client.resumeSession(
    {
      provider: "omp",
      sessionId: "omp-session-1",
      nativeHandle: file,
      metadata: { cwd: dir, model: "9router/deepseek-v4-flash" },
    },
    { model: "openrouter/requested" },
  );
  onTestFinished(() => session.close());

  expect(runtime.recordedLaunches.at(-1)?.model).toBe("openrouter/requested");
});

test("OMP resume reports the original error when no replacement model can be found", async () => {
  const { dir, file } = await writeSessionFile();
  const runtime = new FakeOmp();
  runtime.removeModel("9router/deepseek-v4-flash");
  runtime.recordSessionModel(file, "9router/deepseek-v4-flash");
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

  await expect(
    client.resumeSession({
      provider: "omp",
      sessionId: "omp-session-1",
      nativeHandle: file,
      metadata: { cwd: dir, model: "9router/deepseek-v4-flash" },
    }),
  ).rejects.toThrow("Could not restore model 9router/deepseek-v4-flash");
});

test("OMP resume rethrows a start failure that is not a removed recorded model", async () => {
  const runtime = new FakeOmp();
  runtime.failNextStart(new Error("OMP RPC process exited with code 1: session file unreadable"));
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

  await expect(
    client.resumeSession({
      provider: "omp",
      sessionId: "omp-session-1",
      nativeHandle: "/tmp/omp-session.jsonl",
      metadata: { cwd: "/workspace/project", model: "openrouter/requested" },
    }),
  ).rejects.toThrow("session file unreadable");
  expect(runtime.recordedLaunches).toHaveLength(0);
});

test("OMP resumes a session on the requested model when it differs from the session's", async () => {
  const runtime = new FakeOmp();
  const requestedModel = { provider: "openrouter", id: "requested" };
  runtime.queueSessionSetup((session) => {
    session.state = { ...session.state, model: { provider: "openrouter", id: "recorded" } };
    session.models = [requestedModel];
    session.setModelResult = requestedModel;
  });
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

  const session = await client.resumeSession({
    provider: "omp",
    sessionId: "omp-session-1",
    nativeHandle: "/tmp/omp-session.jsonl",
    metadata: { cwd: "/workspace/project", model: "openrouter/requested" },
  });
  onTestFinished(() => session.close());

  expect(runtime.latestSession().setModelRequests).toEqual([
    { provider: "openrouter", modelId: "requested" },
  ]);
  await expect(session.getRuntimeInfo()).resolves.toMatchObject({ model: "openrouter/requested" });
  expect(session.describePersistence()?.metadata?.model).toBe("openrouter/requested");
});

// OMP writes a session file with the first prompt. An agent reloaded before that (voice mode,
// a plugin change, a daemon restart) has a handle to a file that does not exist yet.
test("OMP resumes a session that never received a prompt as a fresh session", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-omp-unwritten-"));
  const unwritten = path.join(dir, "never-prompted.jsonl");
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

  const session = await client.resumeSession({
    provider: "omp",
    sessionId: "omp-session-unwritten",
    nativeHandle: unwritten,
    metadata: { cwd: dir },
  });
  onTestFinished(() => session.close());

  expect(runtime.recordedLaunches[0]?.argv).not.toContain("--session");
  const nativeHandle = session.describePersistence()?.nativeHandle;
  expect(nativeHandle).toEqual(expect.any(String));
  expect(nativeHandle).not.toBe(unwritten);
});

test("an approval-mode switch before the first prompt starts a fresh OMP session", async () => {
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  const session = await client.createSession({
    provider: "omp",
    cwd: process.cwd(),
    modeId: "full",
  });
  onTestFinished(() => session.close());

  await session.setMode("ask");

  expect(runtime.recordedLaunches).toHaveLength(2);
  expect(runtime.recordedLaunches[1]?.argv).not.toContain("--session");
});

test("an approval-mode switch after the first prompt keeps the OMP conversation", async () => {
  const omp = new OmpHarness();
  await omp.start({ modeId: "full" });
  await omp.runPrompt("remember this", "remembered");
  const sessionFile = omp.runtime().state.sessionFile;

  await omp.setMode("ask");

  expect(omp.runtimeLaunches()[1]?.session).toBe(sessionFile);
});

// What the OMP rpc process prints, and Paseo carries in the startup error, when the model
// recorded in a session file is gone: rpc mode exits instead of falling back.
const MODEL_RESTORE_FAILURE = new Error(
  [
    "OMP RPC process exited with code 1 and signal null",
    "SessionModelRestoreError: Could not restore model kiro/gpt-5.6-sol",
    "      at t8 (/$bunfs/root/chunks/cli-214vxyxy.js:61470:13)",
  ].join("\n"),
);

// OMP only resumes a session file it wrote, so these tests resume a file that exists.
async function writeSessionFile(): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-omp-written-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "omp-session.jsonl");
  await writeFile(file, `${JSON.stringify({ type: "session" })}\n`);
  return { dir, file };
}

test("OMP resumes a session whose recorded model is gone by retrying on its default model", async () => {
  const { dir, file } = await writeSessionFile();
  const runtime = new FakeOmp();
  runtime.failNextStart(MODEL_RESTORE_FAILURE);
  const defaultModelSetup = (session: { state: object }) => {
    session.state = { ...session.state, model: { provider: "anthropic", id: "claude-opus-5-5" } };
  };
  // A probe reads OMP's default model, then the resume retries on it.
  runtime.queueSessionSetup(defaultModelSetup);
  runtime.queueSessionSetup(defaultModelSetup);
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

  const session = await client.resumeSession({
    provider: "omp",
    sessionId: "omp-session-1",
    nativeHandle: file,
    metadata: { cwd: dir, model: "kiro/gpt-5.6-sol" },
  });
  onTestFinished(() => session.close());

  expect(runtime.recordedLaunches).toHaveLength(2);
  expect(runtime.recordedLaunches[1]).toMatchObject({
    session: file,
    model: "anthropic/claude-opus-5-5",
  });
  await expect(session.getRuntimeInfo()).resolves.toMatchObject({
    model: "anthropic/claude-opus-5-5",
  });
  expect(session.describePersistence()?.metadata?.model).toBe("anthropic/claude-opus-5-5");
  const history: AgentStreamEvent[] = [];
  for await (const event of session.streamHistory()) history.push(event);
  expect(history).toContainEqual({
    type: "timeline",
    provider: "omp",
    item: {
      type: "notification",
      level: "warning",
      message:
        "Model kiro/gpt-5.6-sol is no longer available in OMP. This agent now runs on anthropic/claude-opus-5-5.",
    },
  });
});

test("OMP does not retry a resume that failed for another reason", async () => {
  const { dir, file } = await writeSessionFile();
  const runtime = new FakeOmp();
  runtime.failNextStart(new Error("OMP RPC process exited with code 1 and signal null\nboom"));
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

  await expect(
    client.resumeSession({
      provider: "omp",
      sessionId: "omp-session-1",
      nativeHandle: file,
      metadata: { cwd: dir, model: "kiro/gpt-5.6-sol" },
    }),
  ).rejects.toThrow("boom");
  expect(runtime.recordedLaunches).toHaveLength(0);
});

class ManualIdleScheduler implements OmpProviderIdleScheduler {
  private readonly retries: Array<() => void> = [];
  private readonly waiters: Array<{ count: number; resolve: () => void }> = [];
  private waitCount = 0;

  waitForRetry(): Promise<void> {
    this.waitCount += 1;
    for (const waiter of this.waiters.splice(0)) {
      if (this.waitCount >= waiter.count) waiter.resolve();
      else this.waiters.push(waiter);
    }
    return new Promise((resolve) => this.retries.push(resolve));
  }

  waitForWaits(count: number): Promise<void> {
    if (this.waitCount >= count) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push({ count, resolve }));
  }
  waits(): number {
    return this.waitCount;
  }

  retry(): void {
    const resolve = this.retries.shift();
    if (!resolve) throw new Error("OMP has not requested an idle-state retry");
    resolve();
  }
}

/**
 * The provider idle deadline compares Date.now() with the last provider event. Freeze that clock
 * so the test decides how much silence passes, not the speed of the runner.
 */
function freezeProviderClock(): { advance(ms: number): void } {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return {
    advance(ms) {
      vi.setSystemTime(Date.now() + ms);
    },
  };
}

/**
 * The silence watchdog is a real timer. Fake it and the clock together so the test advances
 * across each deadline explicitly instead of sleeping.
 */
function controlProviderTimers(): { advance(ms: number): Promise<void> } {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return {
    advance: async (ms) => {
      await vi.advanceTimersByTimeAsync(ms);
    },
  };
}

class ManualNoTurnScheduler implements OmpNoTurnScheduler {
  private settleResolve: (() => void) | null = null;
  private aborted = false;

  waitForSettle(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      this.aborted = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.settleResolve = resolve;
      signal.addEventListener(
        "abort",
        () => {
          this.aborted = true;
          this.settleResolve = null;
          resolve();
        },
        { once: true },
      );
    });
  }

  settle(): void {
    const resolve = this.settleResolve;
    if (!resolve) throw new Error("OMP has not requested a no-turn settle wait");
    this.settleResolve = null;
    resolve();
  }

  wasAborted(): boolean {
    return this.aborted;
  }
}

class ManualUsagePollScheduler implements OmpUsagePollScheduler {
  private readonly polls: Array<{ active: boolean; callback: () => void }> = [];

  schedulePoll(callback: () => void): () => void {
    const poll = { active: true, callback };
    this.polls.push(poll);
    return () => {
      poll.active = false;
    };
  }

  poll(): void {
    const poll = this.polls.shift();
    if (!poll) throw new Error("OMP has not scheduled a context usage poll");
    if (poll.active) poll.callback();
  }

  activePollCount(): number {
    return this.polls.filter((poll) => poll.active).length;
  }
}

function createToolCatalog(): PaseoToolCatalog {
  return {
    tools: new Map([
      [
        "create_agent",
        {
          name: "create_agent",
          description: "Create a Paseo agent.",
          handler: async () => ({ content: [] }),
        },
      ],
    ]),
    getTool: () => undefined,
    executeTool: async () => ({ content: [] }),
  };
}

async function userEcho(omp: OmpHarness) {
  const userMessages = () => omp.timeline().filter((item) => item.type === "user_message");
  await expect.poll(userMessages, { timeout: 10_000 }).toHaveLength(1);
  return userMessages()[0];
}

function itemOrType(event: AgentStreamEvent) {
  return event.type === "timeline" ? event.item : event.type;
}

describe("OMP agent client and session", () => {
  test("owns launch configuration and registers native host tools", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());

    expect(omp.launchConfiguration()).toEqual({
      cwd: "/tmp/paseo-omp-agent-test",
      protocolMode: "rpc-ui",
      modeId: "ask",
      argv: ["omp", "--mode", "rpc-ui", "--approval-mode", "always-ask"],
    });
    expect(omp.registeredHostTools()).toEqual([
      [expect.objectContaining({ name: "create_agent" })],
    ]);
    expect(omp.capabilities()).toMatchObject({
      supportsMcpServers: true,
      supportsNativePaseoTools: true,
    });
  });

  test("a toolless session runs with no tools, no discovered context and only the given system prompt", async () => {
    const omp = new OmpHarness();
    await omp.start(
      {
        modeId: "ask",
        systemPrompt: "You are the voice helper.",
        daemonAppendSystemPrompt: "Daemon-wide rule.",
        mcpServers: { echo: { type: "stdio", command: "echo-mcp" } },
      },
      createToolCatalog(),
      undefined,
      { toolless: true },
    );

    expect(omp.launchConfiguration().argv).toEqual([
      "omp",
      "--mode",
      "rpc-ui",
      "--approval-mode",
      "always-ask",
      "--no-tools",
      "--no-skills",
      "--no-rules",
      "--no-context-files",
      "--no-extensions",
      "--no-lsp",
      "--no-title",
      "--system-prompt=You are the voice helper.",
      "--no-session",
    ]);
    expect(omp.registeredHostTools()).toEqual([]);
  });

  test.each(["max", "persistent"])(
    "preserves %s as the selected thinking option",
    async (level) => {
      const omp = new OmpHarness();
      await omp.start({ thinkingOptionId: level });

      expect(omp.launchConfiguration().argv).toEqual(expect.arrayContaining(["--thinking", level]));
    },
  );

  test("launches with auto thinking when auto is selected", async () => {
    const omp = new OmpHarness();
    await omp.start({ thinkingOptionId: "auto" });

    expect(omp.launchConfiguration().argv).toEqual(expect.arrayContaining(["--thinking", "auto"]));
  });

  test("keeps auto thinking when resuming a session", async () => {
    const omp = new OmpHarness();
    await omp.resume(
      {
        user: { id: "user-auto", text: "continue" },
        assistant: { id: "assistant-auto", text: "ready" },
      },
      { thinkingOptionId: "auto" },
    );

    expect(omp.launchConfiguration().argv).toEqual(expect.arrayContaining(["--thinking", "auto"]));
  });

  test("launches with write approval mode", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "write" });

    expect(omp.launchConfiguration()).toEqual({
      cwd: "/tmp/paseo-omp-agent-test",
      protocolMode: "rpc-ui",
      modeId: "write",
      argv: ["omp", "--mode", "rpc-ui", "--approval-mode", "write"],
    });
  });

  test("reports OMP background jobs from the background work extension status", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());

    omp.emit({
      type: "extension_ui_request",
      id: "status-1",
      method: "setStatus",
      statusKey: "paseo:background-work",
      statusText: JSON.stringify({
        v: 1,
        jobs: [{ id: "bg_1", type: "bash", label: "sleep 45", command: "sleep 45" }],
      }),
    });

    expect(omp.eventTypes()).toContain("background_work");
  });

  test("emits background work only when the parsed job list changes", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    const job = { id: "bg_1", type: "bash", label: "sleep 45", command: "sleep 45" };
    const task = { id: "task_1", type: "task", label: "explore the repo" };

    omp.publishBackgroundJobs([job, task]);
    omp.publishBackgroundJobs([job, task]);
    expect(omp.backgroundWorkUpdates()).toEqual([
      [
        {
          id: "bg_1",
          kind: "shell",
          description: "sleep 45",
          command: "sleep 45",
          canStop: true,
        },
      ],
    ]);

    omp.emit({
      type: "extension_ui_request",
      id: "status-other",
      method: "setStatus",
      statusKey: "some-other-extension",
      statusText: JSON.stringify({ v: 1, jobs: [{ id: "bg_2", type: "bash", label: "ls" }] }),
    });
    expect(omp.backgroundWorkUpdates()).toHaveLength(1);
  });

  test("stops an idle OMP background job with the kill command once it leaves the inventory", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    omp.publishBackgroundJobs([
      { id: "bg_1", type: "bash", label: "sleep 45", command: "sleep 45" },
    ]);
    const runtime = omp.runtime();
    runtime.dropKilledJobFromStatus = false;

    let stopped = false;
    const stop = omp.stopBackgroundWork("bg_1").then(() => {
      stopped = true;
      return undefined;
    });
    await waitForImmediate();
    await waitForImmediate();
    expect(runtime.prompts).toEqual([{ message: "/jobs kill bg_1", imageCount: 0 }]);
    expect(stopped).toBe(false);

    runtime.publishBackgroundJobs([]);
    await stop;
    expect(omp.timeline()).toEqual([]);
    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual([]);
  });

  test("stops a background job during an active turn without leaking the kill output into it", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    omp.publishBackgroundJobs([
      { id: "bg_1", type: "bash", label: "sleep 45", command: "sleep 45" },
    ]);
    await omp.requireStartTurn("watch the build");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.acceptPrompt("watch the build", "user-1");
    runtime.streamAssistantText("Watching the build.");
    runtime.emit({ type: "command_output", text: "Build log: 3 warnings" });

    await omp.stopBackgroundWork("bg_1");
    const assistantTexts = omp
      .timeline()
      .flatMap((item) => (item.type === "assistant_message" ? [item.text] : []));
    expect(assistantTexts).toContain("Build log: 3 warnings");
    expect(assistantTexts.some((text) => text.includes("Cancelled background job"))).toBe(false);
    expect(runtime.prompts.at(-1)).toEqual({ message: "/jobs kill bg_1", imageCount: 0 });

    runtime.finishTurn();
    await waitForImmediate();
    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual(["turn_started", "turn_completed"]);
    expect(omp.completedTurnCount()).toBe(1);
  });

  const SLEEP_JOB = { id: "bg_1", type: "bash", label: "sleep 45", command: "sleep 45" };
  const WATCH_JOB = { id: "bg_2", type: "bash", label: "npm run watch" };

  test("ends the turn when only a background job is left, and Stop does not end it twice", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    await omp.startTurnWaitingOnJobs("run it in the background", [SLEEP_JOB]);
    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual(["turn_started", "turn_completed"]);

    await omp.stopBackgroundWork("bg_1");

    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual(["turn_started", "turn_completed"]);
    await omp.requireStartTurn("follow up");
  });

  test("keeps listing the remaining background job after Stop reaches the first of two", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    await omp.startTurnWaitingOnJobs("run both", [SLEEP_JOB, WATCH_JOB]);

    await omp.stopBackgroundWork("bg_1");
    expect(omp.backgroundWorkUpdates().at(-1)).toEqual([expect.objectContaining({ id: "bg_2" })]);

    await omp.stopBackgroundWork("bg_2");
    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual(["turn_started", "turn_completed"]);
  });

  test("completes the waiting turn once when OMP ends it itself after Stop", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    await omp.startTurnWaitingOnJobs("run it in the background", [SLEEP_JOB]);
    omp.runtime().endsRunAfterLastKill = true;

    await omp.stopBackgroundWork("bg_1");
    await waitForImmediate();

    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual(["turn_started", "turn_completed"]);
  });

  test("leaves a turn OMP has not run yet alone when an earlier job is stopped", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    omp.publishBackgroundJobs([SLEEP_JOB]);
    omp.runtime().state = { ...omp.runtime().state, isSettled: true, hasPendingAsyncWork: false };
    await omp.requireStartTurn("next question");

    await omp.stopBackgroundWork("bg_1");

    expect(omp.eventTypes().filter(isTurnLifecycle)).not.toContain("turn_completed");
  });

  test("lists background jobs without Stop on OMP without /jobs kill", async () => {
    const omp = new OmpHarness();
    omp.queueCommands([{ name: "jobs", subcommands: [{ name: "full" }] }]);
    await omp.start({ modeId: "ask" }, createToolCatalog());

    omp.publishBackgroundJobs([SLEEP_JOB]);

    expect(omp.backgroundWorkUpdates()).toEqual([
      [expect.objectContaining({ id: "bg_1", canStop: false })],
    ]);
  });

  test("rejects stopping a background job that is not in the inventory without sending a prompt", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    omp.publishBackgroundJobs([
      { id: "bg_1", type: "bash", label: "sleep 45", command: "sleep 45" },
    ]);

    await expect(omp.stopBackgroundWork("bg_9")).rejects.toThrow(
      "Background work is no longer available",
    );
    expect(omp.runtime().prompts).toEqual([]);
  });

  test("rejects stopping a background job on OMP without /jobs kill without sending a prompt", async () => {
    const omp = new OmpHarness();
    omp.queueCommands([{ name: "jobs", subcommands: [{ name: "full" }] }]);
    await omp.start({ modeId: "ask" }, createToolCatalog());
    omp.publishBackgroundJobs([
      { id: "bg_1", type: "bash", label: "sleep 45", command: "sleep 45" },
    ]);

    await expect(omp.stopBackgroundWork("bg_1")).rejects.toThrow(
      "Stopping OMP background jobs requires OMP 18.8.8 or newer",
    );
    expect(omp.runtime().prompts).toEqual([]);
  });

  test("clears the background work inventory when the OMP process exits", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    omp.publishBackgroundJobs([
      { id: "bg_1", type: "bash", label: "sleep 45", command: "sleep 45" },
    ]);

    omp.processExit("OMP RPC process exited with code 1 and signal null");
    expect(omp.backgroundWorkUpdates()).toEqual([[expect.objectContaining({ id: "bg_1" })], null]);
  });

  test("clears background work when the session closes", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());
    omp.publishBackgroundJobs([
      { id: "bg_1", type: "bash", label: "sleep 45", command: "sleep 45" },
    ]);

    await omp.close();
    expect(omp.backgroundWorkUpdates().at(-1)).toBeNull();
  });

  test("passes --thinking when a thinking option is provided", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask", thinkingOptionId: "xhigh" }, createToolCatalog());

    expect(omp.launchConfiguration().argv).toEqual([
      "omp",
      "--mode",
      "rpc-ui",
      "--approval-mode",
      "always-ask",
      "--thinking",
      "xhigh",
    ]);
  });

  test("streams a prompt through completion", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(omp.runPrompt("hello OMP", "hello from OMP")).resolves.toMatchObject({
      finalText: "hello from OMP",
    });
    expect(omp.timeline()).toEqual([
      { type: "user_message", text: "hello OMP", messageId: "user-1" },
      { type: "assistant_message", text: "hello from OMP", messageId: "omp-assistant-1" },
    ]);
    expect(omp.eventTypes().slice(0, 2)).toEqual(["turn_started", "timeline"]);
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("streams OMP advisor messages as distinct tool-call blocks", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.runPromptWithCustomMessage(
      "review this",
      {
        role: "custom",
        content: '<advisory severity="concern">Exercise the failure path.</advisory>',
        customType: "advisor",
        id: "advisor-live-1",
        display: true,
        details: {
          notes: [{ note: "Exercise the failure path.", severity: "concern" }],
        },
      },
      "fixed",
    );

    expect(omp.timeline()).toEqual([
      { type: "user_message", text: "review this", messageId: "user-1" },
      {
        type: "tool_call",
        callId: "omp-advisor:advisor-live-1",
        name: "advisor",
        status: "completed",
        detail: {
          type: "plain_text",
          label: "Advisor · 1 note",
          text: "[concern] Exercise the failure path.",
          icon: "brain",
        },
        metadata: {
          synthetic: true,
          source: "omp_advisor",
          noteCount: 1,
          blockerCount: 0,
        },
        error: null,
      },
      { type: "assistant_message", text: "fixed", messageId: "omp-assistant-1" },
    ]);
  });

  test("completes a streamed assistant turn when agent_end omits messages", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const { completion } = await omp.startPromptWithEmptyAgentEnd(
      "hello OMP",
      "empty terminal payload recovered",
    );
    await expect(completion).resolves.toMatchObject({
      finalText: "empty terminal payload recovered",
    });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("starts and stops context usage polling with the active turn", async () => {
    const scheduler = new ManualUsagePollScheduler();
    const omp = new OmpHarness({ usagePollScheduler: scheduler });
    await omp.start();
    omp.runtime().stats = {
      contextUsage: { tokens: 130, contextWindow: 200_000 },
    };
    omp.runtime().state.contextUsage = { tokens: 99, contextWindow: 100_000 };
    await omp.requireStartTurn("keep working");
    expect(scheduler.activePollCount()).toBe(1);
    scheduler.poll();
    await waitForImmediate();
    expect(omp.usageUpdates()).toEqual([
      {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        totalCostUsd: 0,
        contextWindowMaxTokens: 200_000,
        contextWindowUsedTokens: 130,
      },
    ]);
    expect(scheduler.activePollCount()).toBe(1);
    omp.runtime().abortError = new Error("abort unavailable");
    await expect(omp.interrupt()).rejects.toThrow("abort unavailable");
    expect(scheduler.activePollCount()).toBe(1);
    omp.runtime().abortError = null;
    await omp.interrupt();
    expect(scheduler.activePollCount()).toBe(0);

    await omp.runPrompt("finish normally", "done");
    expect(scheduler.activePollCount()).toBe(0);

    await omp.requireStartTurn("close the session");
    expect(scheduler.activePollCount()).toBe(1);
    await omp.close();
    expect(scheduler.activePollCount()).toBe(0);
  });

  test("a resumed session reports its context usage without running a turn", async () => {
    const scheduler = new ManualUsagePollScheduler();
    const omp = new OmpHarness({ usagePollScheduler: scheduler });
    omp.queueSessionSetup((session) => {
      session.stats = {
        tokens: { input: 1_000, output: 200, cacheRead: 5_000, cacheWrite: 0, total: 6_200 },
        cost: 1.5,
        contextUsage: { tokens: 650_000, contextWindow: 1_000_000 },
      };
    });
    await omp.resume({
      user: { id: "user-history", text: "continue" },
      assistant: { id: "assistant-history", text: "ready" },
    });
    await waitForImmediate();

    expect(omp.usageUpdates()).toEqual([
      {
        inputTokens: 1_000,
        cachedInputTokens: 5_000,
        outputTokens: 200,
        totalCostUsd: 1.5,
        contextWindowMaxTokens: 1_000_000,
        contextWindowUsedTokens: 650_000,
      },
    ]);
    expect(scheduler.activePollCount()).toBe(0);
  });

  test("a turn that starts before the resume usage read returns keeps its own usage", async () => {
    const scheduler = new ManualUsagePollScheduler();
    const omp = new OmpHarness({ usagePollScheduler: scheduler });
    const resumeStats = Promise.withResolvers<OmpSessionStats>();
    omp.queueSessionSetup((session) => {
      session.getSessionStats = () => {
        session.getSessionStats = async () => session.stats;
        return resumeStats.promise;
      };
    });
    await omp.resume({
      user: { id: "user-history", text: "continue" },
      assistant: { id: "assistant-history", text: "ready" },
    });

    await omp.requireStartTurn("keep working");
    omp.runtime().stats = { contextUsage: { tokens: 300, contextWindow: 200_000 } };
    scheduler.poll();
    await waitForImmediate();
    resumeStats.resolve({ contextUsage: { tokens: 100, contextWindow: 200_000 } });
    await waitForImmediate();

    expect(omp.usageUpdates().map((usage) => usage.contextWindowUsedTokens)).toEqual([300]);
  });

  test("does not accept a follow-up until OMP reports stable idle", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.runPrompt("first", "first done", [
      { isStreaming: true, isCompacting: false },
      { isStreaming: false, isCompacting: false },
      { isStreaming: false, isCompacting: false },
    ]);
    await expect(omp.runPrompt("follow-up", "follow-up done")).resolves.toMatchObject({
      finalText: "follow-up done",
    });
  });

  test("stays active while OMP remains busy", async () => {
    const scheduler = new ManualIdleScheduler();
    const omp = new OmpHarness({ providerIdleScheduler: scheduler });
    await omp.start();

    const { completion } = await omp.startPromptUntilProviderIdle("first", "first done", {
      isStreaming: true,
      isCompacting: false,
    });
    await omp.waitForProviderStateChecks(2);
    await scheduler.waitForWaits(1);

    expect(omp.completedTurnCount()).toBe(0);
    scheduler.retry();
    await omp.waitForProviderStateChecks(3);
    await scheduler.waitForWaits(2);
    expect(omp.completedTurnCount()).toBe(0);

    omp.reportProviderState({ isStreaming: false, isCompacting: false });
    scheduler.retry();
    await expect(completion).resolves.toMatchObject({ finalText: "first done" });
  });

  test("stays active when OMP state checks fail", async () => {
    const scheduler = new ManualIdleScheduler();
    const omp = new OmpHarness({ providerIdleScheduler: scheduler });
    await omp.start();
    omp.failProviderStateChecks(new Error("state unavailable"));

    const { completion } = await omp.startPromptUntilProviderIdle("first", "first done", {
      isStreaming: true,
      isCompacting: false,
    });
    await omp.waitForProviderStateChecks(2);
    await scheduler.waitForWaits(1);
    expect(omp.completedTurnCount()).toBe(0);

    omp.failProviderStateChecks(null);
    omp.reportProviderState({ isStreaming: false, isCompacting: false });
    scheduler.retry();
    await expect(completion).resolves.toMatchObject({ finalText: "first done" });
  });

  test("fails a turn when the provider idle gate passes its deadline", async () => {
    const clock = freezeProviderClock();
    const scheduler = new ManualIdleScheduler();
    const omp = new OmpHarness({ providerIdleScheduler: scheduler, providerIdleDeadlineMs: 50 });
    await omp.start();
    const { completion } = await omp.startPromptUntilProviderIdle("first", "first done", {
      isStreaming: true,
      isCompacting: false,
    });
    await scheduler.waitForWaits(1);
    omp.runtime().emit({
      type: "tool_execution_start",
      toolCallId: "tool-at-deadline",
      toolName: "bash",
      args: { command: "sleep 30" },
    });
    expect(omp.runningToolCallIds()).toEqual(["tool-at-deadline"]);
    // The watchdog can reject before the scheduler retry; attach the expectation now.
    const rejection = expect(completion).rejects.toThrow(/provider idle/i);
    clock.advance(60);
    scheduler.retry();
    await rejection;
    expect(omp.runningToolCallIds()).toEqual([]);
    // The provider still owned the turn when the gate expired. Abort it so the
    // next prompt is not rejected with "Agent is already processing".
    expect(omp.wasAborted()).toBe(true);
  });

  test("does not start the idle wait for a non-terminal agent_end", async () => {
    const scheduler = new ManualIdleScheduler();
    const omp = new OmpHarness({ providerIdleScheduler: scheduler, providerIdleDeadlineMs: 50 });
    await omp.start();
    const { completion } = await omp.startPromptWithNonTerminalEnd("first", "first done");

    await delay(70);
    expect(scheduler.waits()).toBe(0);
    expect(omp.completedTurnCount()).toBe(0);

    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.streamAssistantText("continued");
    runtime.state = { ...runtime.state, isStreaming: false, isCompacting: false };
    runtime.finishTurn();

    await expect(completion).resolves.toMatchObject({
      finalText: expect.stringContaining("continued"),
    });
  });

  test("completes the turn when OMP's run ends with only a background job left", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const { completion } = await omp.startPromptAwaitingAsyncWork(
      "watch memory in the background",
      "watcher started",
    );

    // The job still runs (OMP reports pending async work), yet the turn ends.
    await expect(completion).resolves.toMatchObject({ finalText: "watcher started" });
    expect(omp.runtime().state.hasPendingAsyncWork).toBe(true);
    const [promptStarted, promptCompleted] = omp.turnLifecycle();
    expect(promptStarted).toEqual({ type: "turn_started", turnId: expect.any(String) });
    expect(promptCompleted).toEqual({ type: "turn_completed", turnId: promptStarted?.turnId });

    // The job's result starts a run OMP owns. It is a turn of its own, with its own id.
    const runtime = omp.runtime();
    runtime.state = { ...runtime.state, hasPendingAsyncWork: false, isSettled: true };
    runtime.emit({ type: "agent_start" });
    runtime.beginTurn();
    runtime.acceptCustomMessage("Background job bg_1 finished: done");
    runtime.streamAssistantText("the watcher saw no memory pressure", "omp-assistant-2");
    runtime.finishTurn();
    await waitForImmediate();

    const [ownStarted, ownCompleted] = omp.turnLifecycle().slice(2);
    expect(ownStarted).toEqual({ type: "turn_started", turnId: expect.any(String) });
    expect(ownStarted?.turnId).not.toBe(promptStarted?.turnId);
    expect(ownCompleted).toEqual({ type: "turn_completed", turnId: ownStarted?.turnId });
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        text: "the watcher saw no memory pressure",
      }),
    );
  });

  test("extends the idle deadline while the provider keeps producing events", async () => {
    const clock = freezeProviderClock();
    const scheduler = new ManualIdleScheduler();
    const omp = new OmpHarness({ providerIdleScheduler: scheduler, providerIdleDeadlineMs: 80 });
    await omp.start();
    const { completion } = await omp.startPromptUntilProviderIdle("first", "first done", {
      isStreaming: true,
      isCompacting: false,
    });
    await scheduler.waitForWaits(1);

    // 100 ms pass in all, more than the deadline, but OMP spoke 50 ms ago.
    clock.advance(50);
    omp.runtime().emit({ type: "turn_start" });
    clock.advance(50);
    scheduler.retry();
    await waitForImmediate();

    expect(omp.completedTurnCount()).toBe(0);

    omp.reportProviderState({ isStreaming: false, isCompacting: false });
    scheduler.retry();
    await expect(completion).resolves.toMatchObject({ finalText: "first done" });
  });

  test("keeps the turn active while an OMP question waits for the user", async () => {
    const scheduler = new ManualIdleScheduler();
    const omp = new OmpHarness({ providerIdleScheduler: scheduler, providerIdleDeadlineMs: 50 });
    await omp.start();
    const { completion } = await omp.startPromptUntilProviderIdle("first", "first done", {
      isStreaming: true,
      isCompacting: false,
    });
    await scheduler.waitForWaits(1);

    omp.requestToolApproval({ id: "approval-1", tool: "bash", detail: "echo hi" });
    scheduler.retry();
    await delay(70);

    expect(omp.completedTurnCount()).toBe(0);

    omp.reportProviderState({ isStreaming: false, isCompacting: false });
    await omp.respondToPermission("approval-1", { behavior: "allow" });
    await expect(completion).resolves.toMatchObject({ finalText: "first done" });
  });

  test("does not abort when a UI response arrives just before the deadline", async () => {
    const timers = controlProviderTimers();
    const omp = new OmpHarness({ providerIdleDeadlineMs: 50 });
    await omp.start();
    const { outcome } = await omp.startAcceptedPrompt("first");
    const runtime = omp.runtime();
    omp.requestToolApproval({ id: "approval-1", tool: "bash", detail: "echo hi" });

    await timers.advance(40);
    await omp.respondToPermission("approval-1", { behavior: "allow" });
    await timers.advance(30);

    expect(omp.eventTypes()).not.toContain("turn_failed");
    runtime.streamAssistantText("done");
    runtime.finishTurn();
    await expect(outcome).resolves.toBe("resolved");
  });

  test("does not fail a turn while OMP runs the tools its last reply asked for", async () => {
    const timers = controlProviderTimers();
    const omp = new OmpHarness({ providerIdleDeadlineMs: 50 });
    await omp.start();
    const { outcome } = await omp.startAcceptedPrompt("run the build");
    const runtime = omp.runtime();
    runtime.emit({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: {} }],
      },
    });

    // OMP sends nothing while the tool runs, longer than the deadline.
    await timers.advance(120);
    expect(omp.eventTypes()).not.toContain("turn_failed");
    expect(omp.wasAborted()).toBe(false);

    runtime.emit({ type: "turn_start" });
    runtime.streamAssistantText("built");
    runtime.finishTurn();
    await expect(outcome).resolves.toBe("resolved");
  });

  test("keeps the watchdog off when a background job's event follows a non-terminal agent_end", async () => {
    const timers = controlProviderTimers();
    const omp = new OmpHarness({ providerIdleDeadlineMs: 50 });
    await omp.start();
    const { outcome } = await omp.startAcceptedPrompt("start two jobs");
    const runtime = omp.runtime();
    runtime.emit({
      type: "agent_end",
      messages: [],
      isTerminal: false,
      awaitingAsyncWork: true,
    });
    // Stopping one job emits an event while the other keeps running quietly.
    runtime.emit({
      type: "tool_execution_start",
      toolCallId: "stop-job",
      toolName: "bash",
      args: { command: "stop bg_1" },
    });

    await timers.advance(120);
    expect(omp.eventTypes()).not.toContain("turn_failed");
    expect(omp.wasAborted()).toBe(false);

    runtime.emit({ type: "turn_start" });
    runtime.streamAssistantText("done");
    runtime.finishTurn();
    await expect(outcome).resolves.toBe("resolved");
  });

  test("fails a prompt that gets no provider event within the idle deadline", async () => {
    const timers = controlProviderTimers();
    const omp = new OmpHarness({ providerIdleDeadlineMs: 50 });
    await omp.start();
    const completion = omp.startUnansweredPrompt("hung request");
    const rejection = expect(completion).rejects.toThrow(/provider idle/i);

    await timers.advance(60);

    await rejection;
    expect(omp.wasAborted()).toBe(true);
  });

  test("fails a terminal agent_end that never produced an assistant response", async () => {
    const timers = controlProviderTimers();
    const omp = new OmpHarness({ providerIdleDeadlineMs: 50 });
    await omp.start();
    const { completion } = await omp.startPromptWithoutFinalResponse("zero token request");
    const rejection = expect(completion).rejects.toThrow(/provider idle deadline/i);

    await timers.advance(60);

    await rejection;
    expect(omp.completedTurnCount()).toBe(0);
    expect(omp.wasAborted()).toBe(true);
  });

  test("steers a running turn and correlates a template-expanded echo exactly once", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();
    const { turnId } = await session.startTurn("first", { clientMessageId: "client-first" });
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.acceptPrompt("first", "native-first");
    await expect(
      session.steerActiveTurn?.("expand template", {
        expectedTurnId: turnId,
        clientMessageId: "client-steer",
      }),
    ).resolves.toEqual({ status: "accepted" });
    runtime.acceptPrompt("expanded prompt", "native-steer");
    runtime.acceptPrompt("expanded prompt", "native-steer");
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      expect.objectContaining({ messageId: "native-first", clientMessageId: "client-first" }),
      expect.objectContaining({ messageId: "native-steer", clientMessageId: "client-steer" }),
    ]);
  });

  // Every order of: OMP answers the steer, the turn ends, OMP echoes the message. The echo comes
  // in the turn that ran the message, a new one when the old turn is over.
  test.each([
    ["answer", "echo", "end"],
    ["answer", "end", "echo"],
    ["echo", "answer", "end"],
    ["echo", "end", "answer"],
    ["end", "answer", "echo"],
    ["end", "echo", "answer"],
  ] as const)(
    "rule: a steer OMP took is accepted and shown once (%s, %s, %s)",
    async (...order) => {
      const omp = new OmpHarness();
      await omp.start();
      const session = omp.requireSession();
      const { turnId } = await session.startTurn("first", { clientMessageId: "client-first" });
      const runtime = omp.runtime();
      runtime.beginTurn();
      runtime.acceptPrompt("first", "native-first");
      let answer = () => {};
      runtime.steerAnswer = new Promise((resolve) => {
        answer = resolve;
      });
      const steered = session.steerActiveTurn?.("look at this", {
        expectedTurnId: turnId,
        clientMessageId: "client-steer",
      });
      await vi.waitFor(() => expect(runtime.steerRequests).toHaveLength(1));

      let ended = false;
      const steps = {
        answer: async () => {
          answer();
          await steered;
        },
        end: async () => {
          runtime.finishTurn();
          await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));
          ended = true;
        },
        echo: async () => {
          if (ended) runtime.beginTurn();
          runtime.acceptPrompt("look at this", "native-steer");
        },
      };
      for (const step of order) await steps[step]();

      await expect(steered).resolves.toEqual({ status: "accepted" });
      expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
        expect.objectContaining({ messageId: "native-first", clientMessageId: "client-first" }),
        expect.objectContaining({ messageId: "native-steer", clientMessageId: "client-steer" }),
      ]);
    },
  );

  test("reports a steer as not taken when the session closed under it", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();
    const { turnId } = await session.startTurn("first");
    const runtime = omp.runtime();
    let answer = () => {};
    runtime.steerAnswer = new Promise((resolve) => {
      answer = resolve;
    });
    const steered = session.steerActiveTurn?.("too late", { expectedTurnId: turnId });
    await vi.waitFor(() => expect(runtime.steerRequests).toHaveLength(1));
    await session.close();
    answer();
    await expect(steered).resolves.toEqual({ status: "unavailable" });
  });

  test("a run OMP started by itself takes a steer until it ends or is stopped", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();
    const runtime = omp.runtime();
    const startedTurnIds = () =>
      omp.turnLifecycle().flatMap((event) => (event.type === "turn_started" ? event.turnId : []));

    runtime.beginTurn();
    // Each model step starts a "turn" in OMP; the run keeps one id in Paseo.
    runtime.beginTurn();
    const [first, sameRun] = startedTurnIds();
    expect(first).toEqual(expect.any(String));
    expect(sameRun).toBe(first);
    const steer = (expectedTurnId: string) => session.steerActiveTurn?.("news", { expectedTurnId });
    await expect(steer(first!)).resolves.toEqual({ status: "accepted" });
    runtime.finishTurn();
    await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));
    await expect(steer(first!)).resolves.toEqual({ status: "unavailable" });

    runtime.beginTurn();
    const second = startedTurnIds().at(-1)!;
    expect(second).not.toBe(first);
    await omp.interrupt();
    await expect(steer(second)).resolves.toEqual({ status: "unavailable" });
    expect(omp.turnLifecycle().at(-1)).toEqual({ type: "turn_canceled", turnId: second });
    expect(runtime.steerRequests).toHaveLength(1);
  });

  test("reports a rejected steer as unavailable", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();
    const { turnId } = await session.startTurn("first");
    omp.runtime().steerError = new Error("extension command cannot be steered");
    await expect(
      session.steerActiveTurn?.("extension input", { expectedTurnId: turnId }),
    ).resolves.toEqual({ status: "unavailable" });
  });

  test("propagates an OMP steer transport timeout", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();
    const { turnId } = await session.startTurn("first");
    const timeout = new Error(
      "OMP RPC request timed out phase=steer elapsedMs=60000 timeoutMs=60000",
    );
    omp.runtime().steerError = timeout;
    await expect(session.steerActiveTurn?.("second", { expectedTurnId: turnId })).rejects.toBe(
      timeout,
    );
  });

  test("follows the thinking level OMP switches to on its own", async () => {
    const omp = new OmpHarness();
    await omp.start({ thinkingOptionId: "low" });
    const runtime = omp.runtime();

    runtime.emit(
      OmpRuntimeEventSchema.parse({ type: "thinking_level_changed", thinkingLevel: "high" }),
    );
    await waitForImmediate();
    expect((await omp.requireSession().getRuntimeInfo()).thinkingOptionId).toBe("high");

    runtime.emit(
      OmpRuntimeEventSchema.parse({
        type: "thinking_level_changed",
        thinkingLevel: "medium",
        configured: "auto",
      }),
    );
    runtime.emit(
      OmpRuntimeEventSchema.parse({
        type: "thinking_level_changed",
        thinkingLevel: "medium",
        configured: "auto",
      }),
    );
    await waitForImmediate();
    expect((await omp.requireSession().getRuntimeInfo()).thinkingOptionId).toBe("auto");
    expect(omp.eventTypes().filter((type) => type === "thinking_option_changed")).toHaveLength(2);
  });

  test("shows OMP's fallback model without persisting it as the selected model", async () => {
    const omp = new OmpHarness();
    await omp.start({ model: "openrouter/google/gemini-3.8-flash" });
    const runtime = omp.runtime();
    runtime.state = {
      ...runtime.state,
      model: { provider: "openrouter", id: "google/gemini-3.8-flash" },
    };
    runtime.emit({
      type: "retry_fallback_applied",
      from: "openrouter/google/gemini-3.8-flash",
      to: "openrouter/other/model",
      role: "primary",
    });
    runtime.state = { ...runtime.state, model: { provider: "openrouter", id: "other/model" } };
    runtime.state = { ...runtime.state, fastModeEnabled: true, fastModeActive: false };
    runtime.emit({ type: "model_changed" });
    await waitForImmediate();
    expect(omp.eventTypes()).toContain("model_changed");
    expect((await omp.requireSession().getRuntimeInfo()).model).toBe("openrouter/other/model");
    expect(omp.requireSession().describePersistence()?.metadata?.model).toBe(
      "openrouter/google/gemini-3.8-flash",
    );
    expect(omp.requireSession().controls.filter((control) => control.key === "fast_mode")).toEqual([
      expect.objectContaining({
        key: "fast_mode",
        description: expect.stringMatching(/does not apply/i),
      }),
    ]);
  });

  test("Fast stays selected when OMP says it is inactive for the current model", async () => {
    const omp = new OmpHarness();
    await omp.start({ model: "openrouter/google/gemini-3.8-flash" });
    const session = omp.requireSession();
    omp.runtime().fastModeResult = { enabled: true, active: false };
    await session.applyOptions?.({ fast_mode: true });
    expect(omp.runtime().setFastModeRequests).toEqual([true]);
    expect(session.controls.filter((control) => control.key === "fast_mode")).toEqual([
      expect.objectContaining({
        key: "fast_mode",
        description: expect.stringMatching(/does not apply to this model/i),
        tooltip: expect.stringMatching(/does not apply to this model/i),
      }),
    ]);
  });

  test("applies only the options it is given and leaves the runtime alone otherwise", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();

    omp.runtime().fastModeResult = { enabled: true, active: true };
    await session.applyOptions?.({ fast_mode: true });
    expect(omp.runtime().setFastModeRequests).toEqual([true]);

    // A patch without the key leaves the runtime alone.
    await session.applyOptions?.({});
    expect(omp.runtime().setFastModeRequests).toEqual([true]);
  });

  test("rejects a live option the creation schema would reject, and sends nothing", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();

    await expect(session.applyOptions?.({ sandbox_mode: "read-only" })).rejects.toThrow(/omp/i);
    await expect(session.applyOptions?.({ fast_mode: "yes" })).rejects.toThrow(/omp/i);
    expect(omp.runtime().setFastModeRequests).toEqual([]);
  });

  test("a removal turns Fast off, and a Fast the runtime keeps is returned", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();
    omp.runtime().fastModeResult = { enabled: true, active: true };
    await session.applyOptions?.({ fast_mode: true });

    omp.runtime().fastModeResult = { enabled: false, active: false };
    await expect(session.applyOptions?.({ fast_mode: null })).resolves.toEqual({});
    expect(omp.runtime().setFastModeRequests).toEqual([true, false]);

    omp.runtime().fastModeResult = { enabled: false, active: false };
    await expect(session.applyOptions?.({ fast_mode: true })).resolves.toEqual({
      fast_mode: false,
    });
    expect(omp.eventTypes()).not.toContain("options_changed");
  });

  test("a session opened without the Fast it was given says so in its open patch", async () => {
    const omp = new OmpHarness();
    // The fake runtime answers the open-time Fast request with Fast off.
    await omp.start({ providerOptions: { fast_mode: true } });

    expect(omp.requireSession().openOptionsPatch).toEqual({ fast_mode: false });
    expect(omp.eventTypes()).not.toContain("options_changed");
  });

  test("reports a Fast change the runtime made on its own", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();
    omp.runtime().fastModeResult = { enabled: true, active: true };
    await session.applyOptions?.({ fast_mode: true });
    expect(omp.eventTypes()).not.toContain("options_changed");

    omp.runtime().setModelResult = { provider: "openrouter", id: "other/model" };
    omp.runtime().queueStateReports([
      {
        ...omp.runtime().state,
        model: omp.runtime().setModelResult,
        fastModeEnabled: false,
        fastModeActive: false,
      },
    ]);
    await session.setModel?.("openrouter/other/model");

    expect(omp.eventTypes().filter((type) => type === "options_changed")).toHaveLength(1);
  });

  test("shows Fast only when OMP reports its state fields", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const session = omp.requireSession();
    const {
      fastModeEnabled: _enabled,
      fastModeActive: _active,
      ...olderState
    } = omp.runtime().state;
    omp.runtime().state = olderState;
    await session.getRuntimeInfo();
    expect(session.controls.filter((control) => control.key === "fast_mode")).toEqual([]);
    await expect(session.applyOptions?.({ fast_mode: true })).rejects.toThrow(/unavailable/i);
    omp.runtime().state = { ...olderState, fastModeEnabled: false, fastModeActive: false };
    await session.getRuntimeInfo();
    expect(session.controls.filter((control) => control.key === "fast_mode")).toHaveLength(1);
  });

  test("switching model refreshes whether Fast applies", async () => {
    const omp = new OmpHarness();
    await omp.start({ model: "openrouter/google/gemini-3.8-flash" });
    const session = omp.requireSession();
    omp.runtime().fastModeResult = { enabled: true, active: true };
    await session.applyOptions?.({ fast_mode: true });

    omp.runtime().setModelResult = { provider: "openrouter", id: "other/model" };
    omp.runtime().queueStateReports([
      {
        ...omp.runtime().state,
        model: omp.runtime().setModelResult,
        fastModeEnabled: true,
        fastModeActive: false,
      },
    ]);
    await session.setModel?.("openrouter/other/model");
    expect(session.controls.filter((control) => control.key === "fast_mode")).toEqual([
      expect.objectContaining({
        key: "fast_mode",
        description: expect.stringMatching(/does not apply/i),
      }),
    ]);
  });

  test("a replacement runtime starts with the Fast the session has now, not the one it opened with", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "full", providerOptions: { fast_mode: true } });
    const session = omp.requireSession();
    omp.runtime().fastModeResult = { enabled: false, active: false };
    await session.applyOptions?.({ fast_mode: false });

    await omp.setMode("ask");

    // The approval-mode restart starts a second runtime; it must not turn Fast back on.
    expect(omp.runtimeLaunches()).toHaveLength(2);
    expect(omp.runtime().setFastModeRequests).toEqual([]);
  });

  test("a replacement runtime starts with the Fast the session opened with, not the one it was asked for", async () => {
    const omp = new OmpHarness();
    // The fake runtime answers the open-time Fast request with Fast off.
    await omp.start({ modeId: "full", providerOptions: { fast_mode: true } });
    expect(omp.requireSession().openOptionsPatch).toEqual({ fast_mode: false });
    omp.runtime().fastModeResult = { enabled: true, active: true };

    await omp.setMode("ask");

    expect(omp.runtimeLaunches()).toHaveLength(2);
    expect(omp.runtime().setFastModeRequests).toEqual([]);
  });

  test("a replacement runtime that refuses the Fast the session had publishes what it accepted", async () => {
    const omp = new OmpHarness();
    omp.acceptFastOnNextRuntime();
    await omp.start({ modeId: "full", providerOptions: { fast_mode: true } });
    expect(omp.requireSession().openOptionsPatch).toEqual({});

    // The approval-mode restart starts a second runtime, which refuses Fast.
    await omp.setMode("ask");

    expect(omp.optionsChanges()).toEqual([{ fast_mode: false }]);
  });

  test("a Fast change the runtime reports when a turn completes is published", async () => {
    const omp = new OmpHarness();
    omp.acceptFastOnNextRuntime();
    await omp.start({ modeId: "full", providerOptions: { fast_mode: true } });
    omp.runtime().state = { ...omp.runtime().state, fastModeEnabled: false, fastModeActive: false };

    const { completion } = await omp.startPromptUntilProviderIdle("hello", "done", {
      isStreaming: false,
      isCompacting: false,
    });
    await completion;
    await omp.requireSession().getRuntimeInfo();

    expect(omp.optionsChanges()).toEqual([{ fast_mode: false }]);
  });

  test("restores Fast from the initial OMP state on create and resume", async () => {
    const created = new OmpHarness();
    await created.start({ providerOptions: { fast_mode: true } });
    expect(created.runtime().setFastModeRequests).toEqual([true]);
    expect(created.runtime().getStateRequestCount).toBe(1);

    const resumed = new OmpHarness();
    await resumed.resume(
      { user: { id: "user-1", text: "hello" }, assistant: { id: "assistant-1", text: "hi" } },
      { providerOptions: { fast_mode: true } },
    );
    expect(resumed.runtime().setFastModeRequests).toEqual([true]);
    expect(resumed.runtime().getStateRequestCount).toBe(1);
  });

  test("does not complete on OMP's extension-notice agent_end", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(
      omp.runPromptAfterExtensionNotice("hello OMP", "model turn completed"),
    ).resolves.toMatchObject({ finalText: expect.stringContaining("model turn completed") });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("does not complete a turn when a custom message arrives before its user message", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("hello OMP");

    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.acceptCustomMessage("startup notice");

    expect(omp.completedTurnCount()).toBe(0);

    runtime.acceptPrompt("hello OMP", "user-1");
    runtime.streamAssistantText("model turn completed");
    runtime.finishTurn();
    await waitForImmediate();

    expect(omp.completedTurnCount()).toBe(1);
  });

  test("keeps custom context in separate tools while a turn continues", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("Explain the project");
    omp.runtime().beginTurn();
    for (const display of [true, false, true]) {
      omp.emit({
        type: "message_end",
        message: {
          role: "custom",
          customType: "project-context",
          content: [{ type: "text", text: "Project instructions" }],
          details: { project: "example" },
          display,
        },
      });
    }
    const items = omp.timeline();
    expect(items).toEqual(
      [1, 2].map(() => ({
        type: "tool_call",
        callId: expect.stringMatching(/^omp-custom-/),
        name: "project-context",
        status: "completed",
        detail: { type: "plain_text", text: "Project instructions" },
        metadata: {
          synthetic: true,
          customType: "project-context",
          details: { project: "example" },
        },
        error: null,
      })),
    );
    expect(new Set(items.map((item) => item.type === "tool_call" && item.callId)).size).toBe(2);
    expect(omp.completedTurnCount()).toBe(0);
    omp.runtime().finishTurn();
    await waitForImmediate();
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("omits live custom messages when display is false", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(
      omp.runPromptAfterExtensionNotice("hello OMP", "model turn completed", false),
    ).resolves.toMatchObject({ finalText: expect.stringContaining("model turn completed") });
    expect(omp.timeline()).toEqual([
      { type: "user_message", text: "hello OMP", messageId: "user-1" },
      {
        type: "assistant_message",
        text: "model turn completed",
        messageId: "omp-assistant-1",
      },
    ]);
  });

  test("renders a live system-notice custom message as a notification", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.runPrompt("hello OMP", "done");
    omp
      .runtime()
      .acceptCustomMessage(
        [
          "<system-notice>",
          "Background job DocsSmokeTwo has completed.",
          '<task-result id="DocsSmokeTwo" agent="explore" status="completed" duration="21.6s">',
          "<output>done</output>",
          "</task-result>",
          "</system-notice>",
        ].join("\n"),
      );
    omp.runtime().acceptCustomMessage("plain custom status text");

    expect(omp.timeline().filter((item) => item.type === "notification")).toEqual([
      {
        type: "notification",
        level: "info",
        message: "Background job DocsSmokeTwo completed",
      },
    ]);
    expect(
      omp.timeline().filter((item) => item.type !== "notification" && item.type !== "user_message"),
    ).toEqual([
      { type: "assistant_message", text: "done", messageId: "omp-assistant-1" },
      {
        type: "tool_call",
        callId: expect.stringMatching(/^omp-custom-/),
        name: "custom-message",
        status: "completed",
        detail: { type: "plain_text", text: "plain custom status text" },
        metadata: { synthetic: true, customType: "custom-message" },
        error: null,
      },
    ]);
  });

  test("shows a live OMP browser screenshot after its completed tool call", async () => {
    const omp = new OmpHarness();
    await omp.start();
    onTestFinished(() => omp.close());
    omp.emit({
      type: "tool_execution_start",
      toolCallId: "shot-1",
      toolName: "browser_screenshot",
      args: {},
    });
    omp.emit(
      OmpRuntimeEventSchema.parse({
        type: "tool_execution_end",
        toolCallId: "shot-1",
        toolName: "browser_screenshot",
        result: {
          content: [
            { type: "text", text: "Captured browser screenshot (1x1)." },
            {
              type: "image",
              mimeType: "image/png",
              data: ONE_PIXEL_PNG,
            },
          ],
        },
      }),
    );
    await expect
      .poll(() => omp.timeline().slice(-2), { timeout: 500 })
      .toMatchObject([
        {
          type: "tool_call",
          status: "completed",
          detail: {
            output: {
              content: [
                { type: "text", text: "Captured browser screenshot (1x1)." },
                { type: "text", text: "[image]" },
              ],
            },
          },
        },
        { type: "assistant_message", text: expect.stringMatching(/!\[.*\]\(.*\.png\)/) },
      ]);
  });

  test("publishes the queued OMP browser screenshot and reply before close returns", async () => {
    const omp = new OmpHarness();
    await omp.start();
    onTestFinished(() => omp.close());
    await omp.startTurn("capture the page");
    omp.emit({ type: "agent_start" });
    omp.emit(
      OmpRuntimeEventSchema.parse({
        type: "tool_execution_end",
        toolCallId: "shot-1",
        toolName: "browser_screenshot",
        result: {
          content: [{ type: "image", mimeType: "image/png", data: ONE_PIXEL_PNG }],
        },
      }),
    );
    omp.runtime().streamAssistantText("Here is the captured page.");
    omp.runtime().finishTurn();

    const closing = omp.close();
    omp.runtime().acceptCustomMessage("Output after shutdown started");
    await closing;

    expect(omp.timeline().slice(-3)).toMatchObject([
      { type: "tool_call", status: "completed" },
      { type: "assistant_message", text: expect.stringMatching(/!\[.*\]\(.*\.png\)/) },
      { type: "assistant_message", text: "Here is the captured page." },
    ]);
  });

  test("preserves tool intent across live updates and completion", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emit(
      OmpRuntimeEventSchema.parse({
        type: "tool_execution_start",
        toolCallId: "intent-call",
        toolName: "bash",
        args: { command: "echo hello" },
        intent: "Inspect output",
      }),
    );
    omp.emit({
      type: "tool_execution_update",
      toolCallId: "intent-call",
      toolName: "bash",
      partialResult: { output: "hello" },
    });
    omp.emit({
      type: "tool_execution_end",
      toolCallId: "intent-call",
      toolName: "bash",
      result: { output: "hello" },
    });
    expect(omp.timeline().filter((item) => item.type === "tool_call")).toMatchObject([
      { status: "running", metadata: { intent: "Inspect output" } },
      { status: "running", metadata: { intent: "Inspect output" } },
      { status: "completed", metadata: { intent: "Inspect output" } },
    ]);
  });

  test("does not treat a live tool argument named i as intent", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emit(
      OmpRuntimeEventSchema.parse({
        type: "tool_execution_start",
        toolCallId: "ordinary-i",
        toolName: "bash",
        args: { command: "echo hello", i: "ordinary input" },
      }),
    );
    expect(omp.timeline().find((item) => item.type === "tool_call")).not.toHaveProperty("metadata");
  });

  test.each([
    { outcome: "failed", isError: true },
    { outcome: "canceled", isError: false },
  ])("keeps tool intent on a $outcome live tool call", async ({ outcome, isError }) => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.startTurn("run it");
    omp.emit({ type: "agent_start" });
    omp.emit({
      type: "tool_execution_start",
      toolCallId: "intent-call",
      toolName: "bash",
      args: { command: "sleep 10" },
      intent: "Wait for output",
    });
    if (isError) {
      omp.emit({
        type: "tool_execution_end",
        toolCallId: "intent-call",
        toolName: "bash",
        result: { output: "boom" },
        isError,
      });
    } else {
      await omp.interrupt();
    }

    expect(omp.timeline().findLast((item) => item.type === "tool_call")).toMatchObject({
      status: outcome,
      metadata: { intent: "Wait for output" },
    });
  });

  test("shows a concise error for a failed tool while keeping shell output", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emit({
      type: "tool_execution_start",
      toolCallId: "failed-shell",
      toolName: "bash",
      args: { command: "false" },
    });
    omp.emit({
      type: "tool_execution_end",
      toolCallId: "failed-shell",
      toolName: "bash",
      result: {
        content: [{ type: "text", text: "Command exited with code 1" }],
        details: {},
        isError: true,
        exitCode: 1,
      },
      isError: true,
    });
    expect(omp.timeline().at(-1)).toMatchObject({
      type: "tool_call",
      status: "failed",
      error: "Command exited with code 1",
      detail: { type: "shell", command: "false", exitCode: 1 },
    });
  });

  test("uses the exit message when a failed shell has no output", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emit({
      type: "tool_execution_start",
      toolCallId: "empty-shell",
      toolName: "bash",
      args: { command: "false" },
    });
    omp.emit({
      type: "tool_execution_end",
      toolCallId: "empty-shell",
      toolName: "bash",
      result: {
        content: [
          {
            type: "text",
            text: "(no output)\n\nWall time: 0.02 seconds\n\nCommand exited with code 1",
          },
        ],
        isError: true,
      },
      isError: true,
    });
    expect(omp.timeline().at(-1)).toMatchObject({ error: "Command exited with code 1" });
  });

  test("does not duplicate the typed invocation for a live skill expansion", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.runPromptWithCustomMessage(
      "hello",
      {
        role: "custom",
        content: "[IMPORTANT] Full skill body",
        customType: "skill-prompt",
        attribution: "user",
        details: { name: "commit" },
        display: true,
        id: "skill-1",
      },
      "done",
    );
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      { type: "user_message", text: "hello", messageId: "user-1" },
    ]);
    expect(omp.timeline()).not.toContainEqual(
      expect.objectContaining({ text: "[IMPORTANT] Full skill body" }),
    );
  });

  test.each([
    { kind: "initial", priorPrompt: false },
    { kind: "follow-up", priorPrompt: true },
  ])("correlates a $kind skill invocation without a user echo", async ({ priorPrompt }) => {
    const omp = new OmpHarness();
    await omp.start();
    if (priorPrompt) {
      await omp.runPrompt("Reply OK", "OK");
    }

    const typed = "/skill:tldr Summarize: hi.";
    const runtime = omp.runtime();
    const promptStarted = runtime.nextPrompt();
    const run = omp.requireSession().run(typed, { clientMessageId: "client-skill" });
    await promptStarted;
    runtime.beginTurn();
    runtime.emit({
      type: "message_end",
      message: {
        role: "custom",
        content: "[IMPORTANT] Full skill body",
        customType: "skill-prompt",
        attribution: "user",
        details: { name: "tldr", args: "Summarize: hi." },
        display: true,
        id: "skill-1",
      },
    });
    runtime.streamAssistantText("done");
    runtime.finishTurn();
    await run;

    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      ...(priorPrompt ? [{ type: "user_message", text: "Reply OK", messageId: "user-1" }] : []),
      { type: "user_message", text: typed, clientMessageId: "client-skill" },
    ]);
  });

  test("marks an OMP web search details error as failed even without isError", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emit({
      type: "tool_execution_start",
      toolCallId: "search-failed",
      toolName: "web_search",
      args: { query: "Paseo" },
    });
    omp.emit({
      type: "tool_execution_end",
      toolCallId: "search-failed",
      toolName: "web_search",
      result: {
        content: [{ type: "text", text: "Error: All web search providers failed" }],
        details: {
          response: { provider: "mojeek", sources: [] },
          error: "All web search providers failed",
        },
      },
      isError: false,
    });
    expect(omp.timeline().at(-1)).toMatchObject({
      type: "tool_call",
      status: "failed",
      error: "All web search providers failed",
      detail: { type: "search", query: "Paseo" },
    });
  });

  test("does not complete a queued model turn from OMP's local-only hint", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(
      omp.runPromptAfterFalseLocalOnlyHint("hello OMP", "queued model turn completed"),
    ).resolves.toMatchObject({ finalText: "queued model turn completed" });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("/compact on an idle chat is a turn that says what it saved", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.configureCompact({
      tokensBefore: 248_000,
      statsAfter: { contextUsage: { tokens: 21_300, contextWindow: 272_000 } },
    });

    const { events } = await omp.runCompactTurn("/compact focus on tests");

    expect(omp.compactRequests()).toEqual([{ customInstructions: "focus on tests" }]);
    expect(events.map(itemOrType)).toEqual([
      { type: "compaction", status: "loading", trigger: "manual" },
      {
        type: "compaction",
        status: "completed",
        trigger: "manual",
        preTokens: 248_000,
        postTokens: 21_300,
      },
      "turn_completed",
    ]);
    expect(omp.usageUpdates().at(-1)).toMatchObject({
      contextWindowUsedTokens: 21_300,
      contextWindowMaxTokens: 272_000,
    });
  });

  test("/compact gives no token count after when OMP's own count did not go down", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.configureCompact({
      tokensBefore: 9_000,
      statsAfter: { contextUsage: { tokens: 12_000, contextWindow: 272_000 } },
    });

    await omp.runCompactTurn("/compact");

    expect(omp.timeline().at(-1)).toEqual({
      type: "compaction",
      status: "completed",
      trigger: "manual",
      preTokens: 9_000,
    });
  });

  test("a refused /compact says why on its line and does not fail the turn", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.configureCompact({ error: new Error("Nothing to compact (session too small)") });

    const { events } = await omp.runCompactTurn("/compact");

    expect(events.map(itemOrType)).toEqual([
      { type: "compaction", status: "loading", trigger: "manual" },
      {
        type: "compaction",
        status: "completed",
        trigger: "manual",
        outcome: "failed",
        reason: "Nothing to compact (session too small)",
      },
      expect.objectContaining({ type: "error", compaction: true }),
      "turn_completed",
    ]);

    // A second /compact runs again instead of reporting a stuck command.
    omp.configureCompact({});
    await omp.runCompactTurn("/compact");
    expect(omp.completedTurnCount()).toBe(2);
  });

  test("Stop ends a running /compact as stopped", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.configureCompact({ hold: true });
    await omp.startTurn("/compact");

    await omp.interrupt();

    expect(omp.wasAborted()).toBe(true);
    expect(omp.timeline()).toEqual([
      { type: "compaction", status: "loading", trigger: "manual" },
      { type: "compaction", status: "completed", trigger: "manual", outcome: "canceled" },
    ]);
    expect(omp.turnLifecycle().map((event) => event.type)).toEqual(["turn_canceled"]);

    omp.configureCompact({});
    await omp.runCompactTurn("/compact");
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("a /compact that OMP finished before the Stop counts as done", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.configureCompact({ hold: true, tokensBefore: 90_000 });
    await omp.startTurn("/compact");
    omp.runtime().finishHeldCompact();

    await omp.interrupt();

    expect(omp.timeline().at(-1)).toEqual({
      type: "compaction",
      status: "completed",
      trigger: "manual",
      preTokens: 90_000,
    });
  });

  test("a /compact whose OMP process dies ends its line and its turn", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.configureCompact({ hold: true });
    await omp.startTurn("/compact");

    omp.emit({ type: "process_exit", error: "OMP exited" });
    // The CLI runtime fails every open request with the process.
    await omp.runtime().abort();

    await vi.waitFor(() => expect(omp.turnLifecycle()).toHaveLength(1));
    expect(omp.timeline()[1]).toMatchObject({
      type: "compaction",
      status: "completed",
      outcome: "failed",
      reason: "The agent's process stopped",
    });
  });

  test("/compact during an answer leaves the answer's turn open", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.startTurn("keep going");

    await omp.runOutOfBandCommand("/compact");

    const compactions = () => omp.timeline().filter((item) => item.type === "compaction");
    await vi.waitFor(() =>
      expect(compactions()).toEqual([
        { type: "compaction", status: "loading", trigger: "manual" },
        { type: "compaction", status: "completed", trigger: "manual" },
      ]),
    );
    expect(omp.turnLifecycle().filter((event) => event.type !== "turn_started")).toEqual([]);
  });

  test("/goal set forwards the goal to OMP and surfaces goal_updated on the timeline", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const events = await omp.runOutOfBandCommand("/goal set ship the release --budget 5000");
    expect(omp.goalRequests()).toEqual([
      { op: "create", objective: "ship the release", token_budget: 5000 },
    ]);
    // The goal command answers out of band; the goal_updated event is what
    // reaches the timeline, so the command itself emits nothing.
    expect(events).toEqual([]);
    expect(omp.timeline().at(-1)).toMatchObject({
      type: "tool_call",
      name: "omp_goal_updated",
      metadata: { goalStatus: "active" },
    });

    await omp.runOutOfBandCommand("/goal pause");
    await omp.runOutOfBandCommand("/goal resume");
    await omp.runOutOfBandCommand("/goal drop");
    expect(omp.goalRequests().slice(1)).toEqual([
      { op: "pause" },
      { op: "resume" },
      { op: "drop" },
    ]);
    expect(omp.timeline().at(-1)).toMatchObject({
      type: "tool_call",
      name: "omp_goal_updated",
      metadata: { goalStatus: "dropped" },
    });
  });

  test("/goal show reports the current goal and usage errors stay local", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const empty = await omp.runOutOfBandCommand("/goal");
    expect(empty.map((event) => (event.type === "timeline" ? event.item : event.type))).toEqual([
      { type: "assistant_message", text: "No active OMP goal." },
    ]);

    await omp.runOutOfBandCommand("/goal set write tests");
    const shown = await omp.runOutOfBandCommand("/goal show");
    expect(shown.map((event) => (event.type === "timeline" ? event.item : event.type))).toEqual([
      {
        type: "assistant_message",
        text: "Goal: write tests\nStatus: active\nTokens used: 0\nTime used: 0s\nMode: active",
      },
    ]);

    // As in OMP's own /goal, text that names no subcommand is the objective.
    await omp.runOutOfBandCommand("/goal get CI green --budget 900");
    expect(omp.goalRequests().at(-1)).toEqual({
      op: "create",
      objective: "get CI green",
      token_budget: 900,
    });

    // `budget` is an OMP subcommand the RPC goal API cannot run; it never becomes an objective.
    for (const input of ["/goal budget 5000", "/goal pause now"]) {
      const bad = await omp.runOutOfBandCommand(input);
      expect(bad.map((event) => (event.type === "timeline" ? event.item : event.type))).toEqual([
        {
          type: "assistant_message",
          text: "[Error] Usage: /goal <objective> [--budget <tokens>] | /goal set <objective> | /goal pause | /goal resume | /goal drop | /goal show",
        },
      ]);
    }
    expect(omp.goalRequests()).toHaveLength(4);

    omp.configureGoal({ error: new Error("No active goal to pause.") });
    const failed = await omp.runOutOfBandCommand("/goal pause");
    expect(failed.map((event) => (event.type === "timeline" ? event.item : event.type))).toEqual([
      { type: "assistant_message", text: "[Error] Goal command failed: No active goal to pause." },
    ]);
  });

  test("an active goal keeps the turn running across OMP's continuation runs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const scheduler = new ManualIdleScheduler();
      const omp = new OmpHarness({ providerIdleScheduler: scheduler });
      await omp.start();
      await omp.runOutOfBandCommand("/goal ship it");

      // OMP has scheduled the next goal run when the first one yields.
      omp.reportProviderState({ isSettled: false });
      const { completion } = await omp.startPromptUntilProviderIdle("go", "first run", {
        isStreaming: false,
        isCompacting: false,
      });
      await scheduler.waitForWaits(1);
      expect(omp.completedTurnCount()).toBe(0);

      // The continuation run outlasts the first yield's idle deadline; that wait must not
      // fail the turn.
      const runtime = omp.runtime();
      vi.setSystemTime(Date.now() + 3_600_000);
      runtime.beginTurn();
      runtime.streamAssistantText("second run", "omp-assistant-2");
      scheduler.retry();
      await waitForImmediate();
      expect(omp.turnFailures()).toEqual([]);
      expect(omp.completedTurnCount()).toBe(0);

      omp.reportProviderState({ isSettled: true });
      runtime.finishTurn();
      await expect(completion).resolves.toBeDefined();
      expect(omp.completedTurnCount()).toBe(1);
      expect(omp.timeline()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "assistant_message", text: "first run" }),
          expect.objectContaining({ type: "assistant_message", text: "second run" }),
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test("background work alone does not hold a goal turn open", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.runOutOfBandCommand("/goal ship it");

    omp.reportProviderState({ isSettled: false, hasPendingAsyncWork: true });
    await expect(omp.runPrompt("go", "started a long job")).resolves.toMatchObject({
      finalText: "started a long job",
    });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("completes a local-only prompt when no OMP turn begins", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(omp.runPromptWithoutTurn("/model")).resolves.toMatchObject({ finalText: "" });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test.each(["result after ack", "result before ack"] as const)(
    "fails a prompt OMP rejects before its agent runs (%s)",
    async (order) => {
      const omp = new OmpHarness();
      await omp.start();

      await expect(
        omp.runPromptRejectedBeforeAgentRuns(
          "Reply with ok.",
          "No API key found for anthropic.",
          order,
        ),
      ).rejects.toThrow("No API key found for anthropic.");
      expect(omp.turnFailures()).toEqual(["No API key found for anthropic."]);
      expect(omp.completedTurnCount()).toBe(0);
    },
  );

  test("completes a no-turn notify with one notification and no assistant text", async () => {
    const scheduler = new ManualNoTurnScheduler();
    const omp = new OmpHarness({ noTurnScheduler: scheduler });
    await omp.start();
    const prompt = await omp.startPromptWithFalseLocalOnlyResult("/autoresearch off");
    omp.emit({
      type: "extension_ui_request",
      id: "local-notify",
      method: "notify",
      message: "Autoresearch mode disabled",
      notifyType: "info",
    });

    scheduler.settle();
    await expect(prompt.completion).resolves.toMatchObject({ finalText: "" });
    expect(omp.completedTurnCount()).toBe(1);
    expect(omp.timeline().filter((item) => item.type === "notification")).toEqual([
      { type: "notification", level: "info", message: "Autoresearch mode disabled" },
    ]);
    expect(omp.timeline().filter((item) => item.type === "assistant_message")).toEqual([]);
  });

  test("waits for a delayed queued model turn after OMP's local-only result", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const completion = await omp.runPromptAfterDelayedFalseLocalOnlyResult(
      "hello OMP",
      "delayed queued model turn completed",
    );

    expect(completion.completedBeforeTurn).toBe(false);
    expect(completion.result).toMatchObject({ finalText: "delayed queued model turn completed" });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("completes an async local-only result after the settle window", async () => {
    const scheduler = new ManualNoTurnScheduler();
    const omp = new OmpHarness({ noTurnScheduler: scheduler });
    await omp.start();
    const prompt = await omp.startPromptWithFalseLocalOnlyResult("local-only");

    expect(prompt.completed()).toBe(false);
    scheduler.settle();
    await expect(prompt.completion).resolves.toMatchObject({ finalText: "" });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("cancels an async local-only settle when the OMP session closes", async () => {
    const scheduler = new ManualNoTurnScheduler();
    const omp = new OmpHarness({ noTurnScheduler: scheduler });
    await omp.start();
    const prompt = await omp.startPromptWithFalseLocalOnlyResult("local-only");

    await omp.close();

    expect(scheduler.wasAborted()).toBe(true);
    expect(prompt.completed()).toBe(false);
    expect(omp.completedTurnCount()).toBe(0);
  });

  test("preserves a correlated invoked result over a local-only prompt ack", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const completion = await omp.runPromptAfterCorrelatedTrueResult(
      "hello OMP",
      "correlated model turn completed",
    );

    expect(completion.completedBeforeTurn).toBe(false);
    expect(completion.result).toMatchObject({ finalText: "correlated model turn completed" });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("completes an autonomous OMP turn without a foreground turn ID", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.runAutonomousTurn("autonomous turn completed");

    expect(omp.completedTurnCount()).toBe(1);
    expect(omp.timeline()).toContainEqual({
      type: "assistant_message",
      text: "autonomous turn completed",
      messageId: "omp-assistant-1",
    });
  });

  test("resumes an OMP session and replays its history", async () => {
    const omp = new OmpHarness();
    await omp.resume(
      {
        user: { id: "user-history", text: "continue the audit" },
        assistant: { id: "assistant-history", text: "audit context restored" },
      },
      { cwd: "/workspace/resumed", modeId: "ask", thinkingOptionId: "high" },
    );

    expect(omp.launchConfiguration()).toEqual({
      cwd: "/workspace/resumed",
      protocolMode: "rpc-ui",
      modeId: "ask",
      session: expect.stringMatching(/[\\/]paseo-omp-resume-.*[\\/]session\.jsonl$/),
      argv: [
        "omp",
        "--mode",
        "rpc-ui",
        "--approval-mode",
        "always-ask",
        "--thinking",
        "high",
        "--session",
        expect.stringMatching(/[\\/]paseo-omp-resume-.*[\\/]session\.jsonl$/),
      ],
    });
    await expect(omp.history()).resolves.toEqual([
      { type: "user_message", text: "continue the audit", messageId: "user-history" },
      {
        type: "assistant_message",
        text: "audit context restored",
        messageId: "assistant-history",
      },
    ]);
    await expect(
      omp.runPrompt("continue after resume", "resumed follow-up complete"),
    ).resolves.toMatchObject({
      finalText: "resumed follow-up complete",
    });
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        text: "resumed follow-up complete",
      }),
    );
    expect(omp.usageSession()).toMatchObject({ provider: "omp", sessionKey: expect.any(String) });
    await omp.close();
    expect(omp.usageSession()).toBeNull();
  });

  test("maps permissions and sends the selected OMP response", async () => {
    const omp = new OmpHarness();
    await omp.start();

    omp.requestToolApproval({ id: "approval-1", tool: "bash", detail: "git status" });
    expect(omp.pendingPermissions()).toEqual([
      expect.objectContaining({ id: "approval-1", name: "bash", kind: "tool" }),
    ]);

    await omp.respondToPermission("approval-1", { behavior: "allow" });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "approval-1", response: { value: "Approve" } },
    ]);
  });

  test("shows OMP notifications during a turn and while idle with their levels", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.startTurn("work");
    omp.runtime().beginTurn();
    omp.emit({
      type: "extension_ui_request",
      id: "n1",
      method: "notify",
      message: "Working",
      notifyType: "warning",
    });
    omp.runtime().finishTurn();
    omp.emit({
      type: "extension_ui_request",
      id: "n2",
      method: "notify",
      message: "Done",
      notifyType: "info",
    });
    expect(omp.timeline().filter((item) => item.type === "notification")).toEqual([
      { type: "notification", level: "warning", message: "Working" },
      { type: "notification", level: "info", message: "Done" },
    ]);
    expect(omp.timeline().filter((item) => item.type === "assistant_message")).toEqual([]);
  });

  test("maps legacy select options without descriptions and preserves ordinary responses", async () => {
    const omp = new OmpHarness();
    await omp.start();

    omp.emit({
      type: "extension_ui_request",
      id: "select-legacy",
      method: "select",
      title: "Choose",
      options: ["Approve", "Deny"],
    });

    expect(omp.pendingPermissions()[0]?.input).toMatchObject({
      questions: [{ options: [{ label: "Approve" }, { label: "Deny" }] }],
    });
    await omp.respondToPermission("select-legacy", {
      behavior: "allow",
      updatedInput: { answers: { Response: "Deny" } },
    });
    expect(omp.extensionUiResponses()).toContainEqual({
      id: "select-legacy",
      response: { value: "Deny" },
    });
  });

  test("maps described and mixed select metadata by option index", async () => {
    const omp = new OmpHarness();
    await omp.start();

    omp.emit({
      type: "extension_ui_request",
      id: "select-described",
      method: "select",
      title: "Choose",
      options: ["First", "Second", "Third"],
      optionDetails: [{ description: "First detail" }, {}, { description: " \t" }],
    });

    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]?.options).toStrictEqual([
      { label: "First", description: "First detail" },
      { label: "Second" },
      { label: "Third" },
    ]);
  });

  test("accepts malformed or misaligned optional metadata and falls back to labels", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const parsed = OmpRuntimeEventSchema.safeParse({
      type: "extension_ui_request",
      id: "select-malformed",
      method: "select",
      options: ["First", "Second"],
      optionDetails: [{ description: 42 }, { description: "\n\t" }, { description: "extra" }],
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error("Expected malformed metadata event to parse");

    omp.emit(parsed.data);
    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]?.options).toStrictEqual([
      { label: "First" },
      { label: "Second" },
    ]);
  });

  test("exposes OMP modes and commands through the domain session", async () => {
    const omp = new OmpHarness();
    omp.queueCommands([{ name: "review", description: "Review changes", source: "skill" }]);
    await omp.start();

    await expect(omp.availableModes()).resolves.toEqual([
      expect.objectContaining({ id: "full" }),
      expect.objectContaining({ id: "write" }),
      expect.objectContaining({ id: "ask" }),
    ]);
    await expect(omp.commands()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "handoff" }),
        expect.objectContaining({ name: "review", kind: "skill" }),
      ]),
    );
    await expect(omp.setMode("ask")).resolves.toBeUndefined();
    await expect(omp.currentMode()).resolves.toBe("ask");
    expect(omp.runtimeLaunches()[1]?.argv).toContain("--approval-mode");
    expect(omp.runtimeLaunches()[1]?.argv).toContain("always-ask");
  });

  test("appends the selected output style and relaunches the same session when it changes", async () => {
    const omp = new OmpHarness({
      outputStyles: [{ name: "ELI5", description: "keep it simple pls", body: "Small words." }],
    });
    await omp.start({ modeId: "full", systemPrompt: "Paseo prompt" });
    const session = omp.requireSession();
    expect(session.controls.find((control) => control.key === "output_style")).toMatchObject({
      type: "select",
      defaultValue: "default",
      choices: [
        { value: "default", label: "Default" },
        { value: "Proactive" },
        { value: "Concise" },
        { value: "Explanatory" },
        { value: "Learning" },
        { value: "ELI5", label: "ELI5", description: "keep it simple pls" },
      ],
    });
    expect(omp.runtimeSystemPrompts()[0]).toBe("Paseo prompt");
    await omp.runPrompt("remember this", "remembered");
    const sessionFile = omp.runtime().state.sessionFile;

    await session.applyOptions?.({ output_style: "ELI5" });
    const relaunch = omp.runtimeLaunches()[1];
    expect(omp.runtimeSystemPrompts()[1]).toBe(
      "Paseo prompt\n\n# Output style: ELI5\n\nSmall words.",
    );
    expect(relaunch?.session).toBe(sessionFile);
    expect(relaunch?.argv).toContain("yolo");

    await expect(session.applyOptions?.({ output_style: "Pirate" })).rejects.toThrow(
      "OMP output style 'Pirate' is not available",
    );
    expect(omp.runtimeLaunches()).toHaveLength(2);
  });

  test("starts with the output style from the agent's provider options", async () => {
    const omp = new OmpHarness({
      outputStyles: [{ name: "ELI5", body: "Small words." }],
    });
    await omp.start({ providerOptions: { output_style: "ELI5" } });
    expect(omp.runtimeSystemPrompts()[0]).toBe("# Output style: ELI5\n\nSmall words.");
  });

  test("offers Paseo's built-in styles, and a custom style of the same name replaces one", async () => {
    const builtin = new OmpHarness();
    await builtin.start({ providerOptions: { output_style: "Concise" } });
    expect(builtin.runtimeSystemPrompts()[0]).toMatch(
      /^# Output style: Concise\n\nKeep replies short\./,
    );

    const shadowed = new OmpHarness({
      outputStyles: [{ name: "Concise", description: "Mine", body: "Three words max." }],
    });
    await shadowed.start({ providerOptions: { output_style: "Concise" } });
    expect(shadowed.runtimeSystemPrompts()[0]).toBe("# Output style: Concise\n\nThree words max.");
    const control = shadowed
      .requireSession()
      .controls.find((candidate) => candidate.key === "output_style");
    expect(control?.type === "select" ? control.choices.map((choice) => choice.value) : []).toEqual(
      ["default", "Proactive", "Explanatory", "Learning", "Concise"],
    );
  });

  describe("command refresh", () => {
    const review = { name: "review", description: "Review changes", source: "skill" };
    const deploy = { name: "deploy", description: "Deploy the app", source: "skill" };

    async function startWithFakeClock(): Promise<OmpHarness> {
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const omp = new OmpHarness();
      omp.queueCommands([review]);
      await omp.start();
      return omp;
    }

    test("shows a skill installed after the session started once the refresh interval passes", async () => {
      const omp = await startWithFakeClock();
      const cached = await omp.commands();
      expect(cached).toContainEqual(expect.objectContaining({ name: "review" }));
      expect(cached).not.toContainEqual(expect.objectContaining({ name: "deploy" }));

      omp.runtime().commands = [review, deploy];
      vi.setSystemTime(Date.now() + 5_000);

      expect(await omp.commands()).toContainEqual(
        expect.objectContaining({ name: "deploy", kind: "skill" }),
      );
      expect(omp.runtime().refreshCommandsRequestCount).toBe(2);
    });

    test("returns the cached list within the refresh interval", async () => {
      const omp = await startWithFakeClock();
      await omp.commands();

      omp.runtime().commands = [review, deploy];
      vi.setSystemTime(Date.now() + 4_999);

      expect(await omp.commands()).not.toContainEqual(expect.objectContaining({ name: "deploy" }));
      expect(omp.runtime().refreshCommandsRequestCount).toBe(1);
    });

    test("shares one in-flight refresh between concurrent callers", async () => {
      const omp = await startWithFakeClock();

      const [first, second] = await Promise.all([omp.commands(), omp.commands()]);

      expect(second).toBe(first);
      expect(omp.runtime().refreshCommandsRequestCount).toBe(1);
    });

    test("keeps the cached list when a refresh fails", async () => {
      const omp = await startWithFakeClock();
      const cached = await omp.commands();

      omp.runtime().refreshCommandsError = new Error("OMP RPC request timed out");
      omp.runtime().commands = [review, deploy];
      vi.setSystemTime(Date.now() + 5_000);

      await expect(omp.commands()).resolves.toBe(cached);
      expect(omp.runtime().refreshCommandsRequestCount).toBe(2);
    });
  });

  test("restarts the same conversation after an idle process exit", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "full" });
    await omp.runPrompt("start the conversation", "started");
    const previousId = omp.runtime().state.sessionId;
    const sessionFile = omp.runtime().state.sessionFile;
    omp.processExit("OMP RPC process exited with code null and signal SIGKILL\nBun crashed", {
      code: null,
      signal: "SIGKILL",
    });
    // The raw exit and stderr go to the daemon log; the chat gets plain words.
    expect(omp.turnFailures()).toEqual([
      "The agent's process was stopped (SIGKILL). Send a message to restart it.",
    ]);

    await omp.startTurn("remember the conversation");
    expect(omp.runtimeLaunches()).toHaveLength(2);
    expect(omp.runtimeLaunches()[1]?.session).toBe(sessionFile);
    expect(omp.runtime().state.sessionId).toBe(previousId);
    expect(omp.threadStartedSessionIds()).toEqual([]);
    expect(omp.runtime().prompts).toEqual([
      { message: "remember the conversation", imageCount: 0 },
    ]);
  });

  test("restarts a process that dies mid-turn on its session file and continues the turn", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("sleep 30");
    omp.runtime().beginTurn();
    const sessionFile = omp.runtime().state.sessionFile;
    omp.processExit("OMP RPC process exited with code 1 and signal null", { code: 1 });

    await vi.waitFor(() => expect(omp.runtime().resumeRequests).toBe(1));
    expect(omp.runtimeLaunches()).toHaveLength(2);
    expect(omp.runtimeLaunches()[1]?.session).toBe(sessionFile);
    // OMP's resume continues without a user message, so no prompt is sent again.
    expect(omp.runtime().prompts).toEqual([]);
    await vi.waitFor(() =>
      expect(omp.timeline()).toContainEqual({
        type: "notification",
        level: "warning",
        message: "The agent's process exited (code 1). Paseo restarted it and continued.",
      }),
    );

    omp.runtime().beginTurn();
    omp.runtime().streamAssistantText("slept");
    omp.runtime().finishTurn();
    await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));
    expect(omp.turnFailures()).toEqual([]);
  });

  test("fails the turn in plain words after two restarts in one turn", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("work");
    omp.runtime().beginTurn();
    for (const launches of [2, 3]) {
      omp.processExit("OMP RPC process exited with code 1 and signal null", { code: 1 });
      await vi.waitFor(() => expect(omp.runtimeLaunches()).toHaveLength(launches));
      await vi.waitFor(() => expect(omp.runtime().resumeRequests).toBe(1));
    }
    omp.processExit("OMP RPC process exited with code null and signal SIGKILL", {
      code: null,
      signal: "SIGKILL",
    });
    await waitForImmediate();

    expect(omp.turnFailures()).toEqual([
      "The agent's process was stopped (SIGKILL) again after Paseo restarted it 2 times in this turn. Send a message to continue.",
    ]);
    expect(omp.runtimeLaunches()).toHaveLength(3);
  });

  test("asks for the message again when the process dies before OMP takes it", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.runtime().holdNextPrompt();
    await omp.startTurn("work");
    omp.processExit("OMP RPC process exited with code 1 and signal null", { code: 1 });
    await omp
      .runtime()
      .failHeldPrompt(new Error("OMP RPC process exited with code 1 and signal null"));

    expect(omp.turnFailures()).toEqual([
      "The agent's process exited (code 1) before it started on your message. Send it again.",
    ]);
    expect(omp.runtimeLaunches()).toHaveLength(1);
  });

  test("fails the turn when the restarted process cannot continue it", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("work");
    omp.runtime().beginTurn();
    omp.failNextResume(new Error("Unknown command: resume"));
    omp.processExit("OMP RPC process exited with code 1 and signal null", { code: 1 });

    await vi.waitFor(() =>
      expect(omp.turnFailures()).toEqual([
        "The agent's process exited (code 1), and Paseo could not continue the turn (Unknown command: resume). Send a message to try again.",
      ]),
    );
    expect(omp.timeline().some((item) => item.type === "notification")).toBe(false);
  });

  test("completes a turn whose reply ended before the process died", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const { completion } = await omp.startPromptUntilProviderIdle("work", "done", {
      isStreaming: true,
      isCompacting: false,
    });
    omp.processExit("OMP RPC process exited with code 1 and signal null", { code: 1 });

    await completion;
    expect(omp.completedTurnCount()).toBe(1);
    expect(omp.turnFailures()).toEqual([]);
    expect(omp.runtimeLaunches()).toHaveLength(1);
  });

  test("does not restart a process that Stop retired", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("work");
    omp.runtime().beginTurn();
    omp.processExit("OMP RPC process exited with code null and signal SIGKILL", {
      code: null,
      signal: "SIGKILL",
      stopTimedOut: true,
    });
    await waitForImmediate();

    expect(omp.canceledTurnCount()).toBe(1);
    expect(omp.runtimeLaunches()).toHaveLength(1);
  });

  test("ignores a prompt rejection a previous OMP process left for a reused request id", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emit({
      type: "prompt_result",
      id: "req_1",
      agentInvoked: false,
      status: "error",
      error: { message: "No API key found for anthropic." },
    });
    omp.processExit("OMP RPC process exited with code 1 and signal null", { code: 1 });

    await omp.runPromptWithoutTurnOnNextRuntime("/session", "req_1");

    expect(omp.runtimeLaunches()).toHaveLength(2);
    expect(omp.turnFailures()).toEqual([
      "The agent's process exited (code 1). Send a message to restart it.",
    ]);
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("reports an immediate relaunch failure without retrying in a loop", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.processExit("OMP RPC process exited with code null and signal SIGKILL", {
      code: null,
      signal: "SIGKILL",
    });
    omp.failNextStart(new Error("Bun failed during startup"));
    await omp.startTurn("continue");
    expect(omp.turnFailures()).toEqual([
      "The agent's process was stopped (SIGKILL). Send a message to restart it.",
      "Bun failed during startup",
    ]);
    expect(omp.runtimeLaunches()).toHaveLength(1);
  });

  test("rejects a pending recovery start and closes its processes when the session closes", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.processExit("OMP RPC process exited with code 1 and signal null");
    const turn = omp.startTurnDetached("continue");
    const rejected = expect(turn).rejects.toThrow("closed");
    await omp.close();
    await rejected;
    await waitForImmediate();
    expect(omp.runtimeSessions().every((session) => session.closed)).toBe(true);
  });

  test("announces a fresh native session when an internal agent recovers", async () => {
    const omp = new OmpHarness();
    await omp.start({ internal: true });
    const previousId = omp.runtime().state.sessionId;
    omp.processExit("OMP RPC process exited with code 1 and signal null");
    await omp.startTurn("continue");
    expect(omp.runtimeLaunches()[1]?.argv).toContain("--no-session");
    expect(omp.runtime().state.sessionId).not.toBe(previousId);
    expect(omp.threadStartedSessionIds()).toEqual([omp.runtime().state.sessionId]);
  });

  test("leaves the current approval mode in place when relaunch fails", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "full" });
    omp.failNextStart(new Error("OMP launch failed"));
    await expect(omp.setMode("ask")).rejects.toThrow("OMP launch failed");
    expect(await omp.currentMode()).toBe("full");
    expect(omp.runtimeLaunches()).toHaveLength(1);
  });

  test("rejects a running approval-mode change until the turn ends", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "full" });
    await omp.requireStartTurn("work");
    await expect(omp.setMode("ask")).resolves.toEqual({
      type: "warning",
      message: "Change approval mode once the current turn ends",
    });
    expect(omp.runtimeLaunches()).toHaveLength(1);
    expect(await omp.currentMode()).toBe("full");
  });

  test("rewinds natively, interrupts, and shuts down", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.rewind("user-history", "from history");
    expect(omp.branchRequests()).toEqual(["user-history"]);

    await omp.interruptActiveTurn("stop me");
    expect(omp.wasAborted()).toBe(true);
    expect(omp.canceledTurnCount()).toBe(1);

    await omp.close();
    expect(omp.isClosed()).toBe(true);
  });

  test("interrupt terminalizes in-flight tool calls and running subagents", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.requireStartTurn("run something slow");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.emit({
      type: "tool_execution_start",
      toolCallId: "tool-1",
      toolName: "bash",
      args: { command: "sleep 30" },
    });
    runtime.emit({
      type: "subagent_lifecycle",
      payload: {
        id: "child-1",
        agent: "worker",
        status: "started",
        parentToolCallId: "tool-1",
        index: 0,
      },
    });
    expect(omp.runningToolCallIds()).toEqual(["tool-1"]);
    expect(omp.subagentUpserts()).toEqual([{ id: "child-1", status: "running" }]);

    await omp.interrupt();

    expect(omp.canceledTurnCount()).toBe(1);
    expect(omp.runningToolCallIds()).toEqual([]);
    expect(omp.subagentUpserts()).toEqual([
      { id: "child-1", status: "running" },
      { id: "child-1", status: "canceled" },
    ]);

    // Late progress after interrupt must not resurrect a running card.
    runtime.emit({
      type: "subagent_progress",
      payload: {
        id: "child-1",
        agent: "worker",
        index: 0,
        progress: { id: "child-1", status: "running" },
        parentToolCallId: "tool-1",
      },
    });
    expect(omp.runningToolCallIds()).toEqual([]);
  });

  test("an interrupt that OMP reports as an aborted turn cancels instead of failing", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.requireStartTurn("do something long");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.emit({
      type: "tool_execution_start",
      toolCallId: "tool-1",
      toolName: "bash",
      args: { command: "sleep 30" },
    });
    runtime.streamAssistantText("working on it");
    // OMP ends the turn with an aborted terminal response before answering the abort.
    runtime.onAbort = () => {
      runtime.emit({ type: "message_end", message: ABORTED_TERMINAL_RESPONSE });
      runtime.finishTurn(ABORTED_TERMINAL_RESPONSE);
    };

    await omp.interrupt();
    await waitForImmediate();
    await waitForImmediate();

    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual(["turn_started", "turn_canceled"]);
    expect(omp.runningToolCallIds()).toEqual([]);
  });

  test("an aborted turn that settles after the interrupt cancels exactly once", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.requireStartTurn("do something long");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.streamAssistantText("working on it");
    // The provider-idle check is still in flight when the abort is acknowledged.
    const releaseState = runtime.holdStateRequests();
    runtime.emit({ type: "message_end", message: ABORTED_TERMINAL_RESPONSE });
    runtime.finishTurn(ABORTED_TERMINAL_RESPONSE);

    await omp.interrupt();
    releaseState();
    await waitForImmediate();
    await waitForImmediate();

    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual(["turn_started", "turn_canceled"]);
  });

  test("an autonomous OMP turn aborted with no client turn id cancels", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.streamAssistantText("autonomous work");
    runtime.onAbort = () => {
      runtime.emit({ type: "message_end", message: ABORTED_TERMINAL_RESPONSE });
      runtime.finishTurn(ABORTED_TERMINAL_RESPONSE);
    };

    await omp.interrupt();
    await waitForImmediate();
    await waitForImmediate();

    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual(["turn_started", "turn_canceled"]);
  });

  test("asks OMP for delta-only message updates on attach", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.waitForEventFilters(1);

    expect(omp.eventFilterRequests()).toEqual([
      { events: [...OMP_HANDLED_EVENT_TYPES], messageUpdates: "delta" },
    ]);
  });

  test("streams text from delta-projected OMP message updates", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("hello");
    const runtime = omp.runtime();

    runtime.emit({
      type: "message_update",
      messageId: "omp-message-1",
      message: { role: "assistant" },
      assistantMessageEvent: {
        type: "text_start",
        contentIndex: 0,
        block: { type: "text", text: "" },
      },
    });
    runtime.emit({
      type: "message_update",
      messageId: "omp-message-1",
      message: { role: "assistant" },
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello " },
    });
    runtime.emit({
      type: "message_update",
      messageId: "omp-message-1",
      message: { role: "assistant" },
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "world" },
    });
    runtime.emit({
      type: "message_update",
      messageId: "omp-message-1",
      message: { role: "assistant" },
      assistantMessageEvent: { type: "text_end", contentIndex: 0 },
    });

    expect(omp.timeline()).toEqual([
      { type: "assistant_message", text: "hello ", messageId: "omp-message-1" },
      { type: "assistant_message", text: "world", messageId: "omp-message-1" },
    ]);
  });

  test("keeps full message updates when OMP rejects the delta projection", async () => {
    const omp = new OmpHarness();
    omp.failEventFilter(new Error("Unknown command: set_event_filter"));
    await omp.start();
    await omp.waitForEventFilters(1);
    await omp.requireStartTurn("hello");
    const runtime = omp.runtime();
    const message: OmpAgentMessage = {
      role: "assistant",
      responseId: "omp-response-1",
      content: [],
    };

    runtime.emit({ type: "message_start", message });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_start", contentIndex: 0 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "full" },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_end", contentIndex: 0 },
    });

    expect(omp.timeline()).toEqual([
      { type: "assistant_message", text: "full", messageId: "omp-response-1" },
    ]);
  });

  test("streams OMP content blocks by content index when an earlier thinking delta arrives late", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("hello");
    const runtime = omp.runtime();
    const message: OmpAgentMessage = {
      role: "assistant",
      responseId: "omp-response-1",
      content: [
        { type: "thinking", thinking: "" },
        { type: "text", text: "" },
      ],
    };

    runtime.emit({ type: "message_start", message });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "verify" },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_start", contentIndex: 1 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Answer" },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "." },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_end", contentIndex: 0 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: " complete." },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_end", contentIndex: 1 },
    });

    expect(omp.timeline()).toEqual([
      { type: "reasoning", text: "verify" },
      { type: "reasoning", text: "." },
      { type: "assistant_message", text: "Answer", messageId: "omp-response-1" },
      { type: "assistant_message", text: " complete.", messageId: "omp-response-1" },
    ]);
  });

  test("keeps OMP answer text and fenced code blocks intact when thinking interleaves mid-word", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("show code");
    const runtime = omp.runtime();
    const message: OmpAgentMessage = {
      role: "assistant",
      responseId: "omp-response-1",
      content: [],
    };

    runtime.emit({ type: "message_start", message });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_start", contentIndex: 0 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 0,
        delta: '```ts\nconst msg = "Validation makes that fail lou',
      },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_start", contentIndex: 1 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: {
        type: "thinking_delta",
        contentIndex: 1,
        delta: "All green. Note: the broker caches this value.",
      },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_end", contentIndex: 1 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 0,
        delta: 'dly instead of silently";\n```',
      },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_end", contentIndex: 0 },
    });

    expect(omp.timeline()).toEqual([
      {
        type: "assistant_message",
        text: '```ts\nconst msg = "Validation makes that fail lou',
        messageId: "omp-response-1",
      },
      {
        type: "assistant_message",
        text: 'dly instead of silently";\n```',
        messageId: "omp-response-1",
      },
      {
        type: "reasoning",
        text: "All green. Note: the broker caches this value.",
      },
    ]);
  });

  test("flushes buffered OMP content when Stop interrupts a turn mid-stream", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("stop mid-stream");
    const runtime = omp.runtime();
    const message: OmpAgentMessage = {
      role: "assistant",
      responseId: "omp-response-1",
      content: [],
    };
    runtime.beginTurn();
    runtime.emit({ type: "message_start", message });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "plan" },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_start", contentIndex: 1 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "partial answer" },
    });

    expect(omp.timeline()).toEqual([{ type: "reasoning", text: "plan" }]);

    // OMP aborts without emitting message_end before agent_end.
    runtime.onAbort = () => {
      runtime.finishTurn(ABORTED_TERMINAL_RESPONSE);
    };
    await omp.interrupt();
    await waitForImmediate();
    await waitForImmediate();

    expect(omp.timeline()).toEqual([
      { type: "reasoning", text: "plan" },
      { type: "assistant_message", text: "partial answer", messageId: "omp-response-1" },
    ]);
    expect(omp.eventTypes().filter(isTurnLifecycle)).toEqual(["turn_started", "turn_canceled"]);
  });

  test("does not stall later OMP text blocks behind a non-streamed or toolCall entry at index 0", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("hello");
    const runtime = omp.runtime();
    const message: OmpAgentMessage = {
      role: "assistant",
      responseId: "omp-response-1",
      content: [
        { type: "toolCall", id: "tc-1", name: "bash", arguments: {} },
        { type: "text", text: "" },
      ],
    };

    const parsedToolStart = OmpRuntimeEventSchema.parse({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "toolcall_start", contentIndex: 0 },
    });
    runtime.emit({ type: "message_start", message });
    runtime.emit(parsedToolStart);
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_start", contentIndex: 1 },
    });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Immediate" },
    });

    expect(omp.timeline()).toEqual([
      { type: "assistant_message", text: "Immediate", messageId: "omp-response-1" },
    ]);
  });

  test("flushes indexed OMP blocks under the previous message id when its end event is missing", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("hello");
    const runtime = omp.runtime();
    const firstMessage: OmpAgentMessage = {
      role: "assistant",
      responseId: "omp-response-1",
      content: [],
    };
    const secondMessage: OmpAgentMessage = {
      role: "assistant",
      responseId: "omp-response-2",
      content: [],
    };

    runtime.emit({ type: "message_start", message: firstMessage });
    runtime.emit({
      type: "message_update",
      message: firstMessage,
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "think" },
    });
    runtime.emit({
      type: "message_update",
      message: firstMessage,
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "answer" },
    });
    runtime.emit({ type: "message_start", message: secondMessage });

    expect(omp.timeline()).toEqual([
      { type: "reasoning", text: "think" },
      { type: "assistant_message", text: "answer", messageId: "omp-response-1" },
    ]);
  });

  test("a resumed session does not re-emit replayed events as live timeline items", async () => {
    const omp = new OmpHarness();
    await omp.resume({
      user: { id: "user-history", text: "continue the audit" },
      assistant: { id: "assistant-history", text: "audit context restored" },
    });

    const runtime = omp.runtime();
    // OMP replays pre-existing conversation on startup with --session.
    runtime.acceptPrompt("continue the audit", "user-history");
    runtime.streamAssistantText("audit context restored", "assistant-history");
    expect(omp.timeline()).toEqual([]);

    // The first live prompt flows normally.
    await expect(omp.runPrompt("next step", "on it")).resolves.toMatchObject({
      finalText: "on it",
    });
    expect(omp.timeline()).toEqual([
      { type: "user_message", text: "next step", messageId: "user-1" },
      { type: "assistant_message", text: "on it", messageId: "omp-assistant-1" },
    ]);
  });

  describe("resolves the rewind entry ID when OMP's user message_end has none", () => {
    async function startTurn(
      text: string,
      branchMessages: Array<{ entryId: string; text: string }> = [],
    ) {
      const omp = new OmpHarness();
      await omp.start();
      omp.runtime().branchMessages = branchMessages;
      await omp.requireSession().startTurn(text, { clientMessageId: "client-1" });
      omp.runtime().beginTurn();
      return omp;
    }

    function acceptPromptWithoutId(omp: OmpHarness, content: OmpAgentMessage["content"]): void {
      omp.runtime().emit({
        type: "message_end",
        message: { role: "user", content } as OmpAgentMessage,
      });
    }

    test("matches multi-part prompt text the way OMP joins it", async () => {
      const omp = await startTurn("first\n\nsecond");
      omp.runtime().branchMessages.push({ entryId: "entry-1", text: "firstsecond" });
      acceptPromptWithoutId(omp, [
        { type: "text", text: "first" },
        { type: "text", text: "second" },
      ]);
      expect(await userEcho(omp)).toMatchObject({
        messageId: "entry-1",
        clientMessageId: "client-1",
      });
    });

    test("waits for an entry OMP persists after the frame", async () => {
      const omp = await startTurn("continue", [{ entryId: "entry-old", text: "continue" }]);
      acceptPromptWithoutId(omp, "continue");
      await new Promise((resolve) => setTimeout(resolve, 20));
      omp.runtime().branchMessages.push({ entryId: "entry-new", text: "continue" });
      expect(await userEcho(omp)).toMatchObject({
        messageId: "entry-new",
        clientMessageId: "client-1",
      });
    });
  });

  test("re-emitted user message_end frames dedupe by native entry id", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(omp.runPrompt("hello OMP", "hello from OMP")).resolves.toMatchObject({
      finalText: "hello from OMP",
    });
    // OMP can re-send message_end for an entry it already surfaced.
    omp.runtime().acceptPrompt("hello OMP", "user-1");
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      { type: "user_message", text: "hello OMP", messageId: "user-1" },
    ]);
  });
});
test("omp runtime safety protects queued replies and runtime-owned activity", async () => {
  const runtime = new FakeOmp();
  const session = await new OmpAgentClient({ logger: createTestLogger(), runtime }).createSession({
    provider: "omp",
    cwd: process.cwd(),
  });
  onTestFinished(() => session.close());
  const native = runtime.latestSession();
  native.state.isSettled = true;
  native.state.hasPendingAsyncWork = false;
  expect(await session.canStopRuntime!()).toBe(true);
  native.state.queuedMessageCount = 1;
  expect(await session.canStopRuntime!()).toBe(false);
  native.state.queuedMessageCount = 0;
  native.state.isStreaming = true;
  expect(await session.canStopRuntime!()).toBe(false);
  native.state.isStreaming = false;
  native.state.isCompacting = true;
  expect(await session.canStopRuntime!()).toBe(false);
  native.state.isCompacting = false;
  expect(await session.canStopRuntime!()).toBe(true);
  native.getStateError = new Error("Unable to prove idle");
  await expect(session.canStopRuntime!()).rejects.toThrow("Unable to prove idle");
});

test("OMP runtime safety retains async work after the foreground turn finishes", async () => {
  const runtime = new FakeOmp();
  const session = await new OmpAgentClient({ logger: createTestLogger(), runtime }).createSession({
    provider: "omp",
    cwd: process.cwd(),
  });
  onTestFinished(() => session.close());
  const native = runtime.latestSession();
  native.state.hasPendingAsyncWork = true;
  native.state.isSettled = false;
  const prompted = native.nextPrompt();
  const run = session.run("start a background job");
  await prompted;
  native.beginTurn();
  native.acceptPrompt("start a background job", "async-user");
  native.streamAssistantText("Job started in background");
  native.finishTurn();
  await run;
  expect(native.state.isStreaming).toBe(false);
  expect(native.state.queuedMessageCount).toBe(0);
  expect(await session.canStopRuntime!()).toBe(false);
  // The delivery is drained, but an admitted/scheduled continuation still prevents settlement.
  native.state.hasPendingAsyncWork = false;
  expect(await session.canStopRuntime!()).toBe(false);
  native.state.isSettled = true;
  expect(await session.canStopRuntime!()).toBe(true);
});

test.each([
  { hasPendingAsyncWork: true, isSettled: true, expected: false },
  { hasPendingAsyncWork: false, isSettled: false, expected: false },
  { hasPendingAsyncWork: false, isSettled: true, expected: true },
  { hasPendingAsyncWork: undefined, isSettled: true, expected: false },
  { hasPendingAsyncWork: false, isSettled: undefined, expected: false },
  { hasPendingAsyncWork: undefined, isSettled: undefined, expected: false },
])(
  "OMP runtime safety requires explicit settlement: %j",
  async ({ hasPendingAsyncWork, isSettled, expected }) => {
    const runtime = new FakeOmp();
    const session = await new OmpAgentClient({ logger: createTestLogger(), runtime }).createSession(
      {
        provider: "omp",
        cwd: process.cwd(),
      },
    );
    onTestFinished(() => session.close());
    const native = runtime.latestSession();
    const response = { ...native.state };
    if (hasPendingAsyncWork !== undefined) response.hasPendingAsyncWork = hasPendingAsyncWork;
    if (isSettled !== undefined) response.isSettled = isSettled;
    // Legacy get_state responses stay valid; missing safety fields never imply settlement.
    native.state = OmpSessionStateSchema.parse(response);
    expect(native.state.hasPendingAsyncWork).toBe(hasPendingAsyncWork);
    expect(native.state.isSettled).toBe(isSettled);
    expect(await session.canStopRuntime!()).toBe(expected);
  },
);

test.each([false, true])(
  "image prompt keeps OMP's vision capability contract (vision: %s)",
  async (vision) => {
    const runtime = new FakeOmp();
    runtime.queueSessionSetup((session) => {
      session.state = {
        ...session.state,
        model: {
          provider: "test",
          id: "image-model",
          input: vision ? ["text", "image"] : ["text"],
        },
      };
    });
    const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
    const session = await client.createSession({ provider: "omp", cwd: process.cwd() });
    onTestFinished(() => session.close());
    const bytes = Buffer.from("OMP attachment fixture");
    const first = session.startTurn([
      { type: "text", text: "Describe this image." },
      { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
    ]);
    await expect(session.startTurn("overlapping prompt")).rejects.toThrow("already active");
    await first;
    const [prompt] = runtime.latestSession().prompts;
    expect(prompt.imageCount).toBe(vision ? 1 : 0);
    if (vision) expect(prompt.message).toBe("Describe this image.");
    else {
      const imagePath = prompt.message.match(/\[Image available at: (.+)\]/)?.[1];
      expect(imagePath).toBeTruthy();
      expect(await readFile(imagePath!)).toEqual(bytes);
      await rm(imagePath!);
    }
  },
);

test("interrupting OMP during image conversion cancels the admitted turn and permits a follow-up", async () => {
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  const session = await client.createSession({ provider: "omp", cwd: process.cwd() });
  onTestFinished(() => session.close());
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  let admitted = false;
  const first = session
    .startTurn([
      {
        type: "image",
        data: Buffer.alloc(16 * 1024 * 1024, 53).toString("base64"),
        mimeType: "image/png",
      },
    ])
    .then((result) => {
      admitted = true;
      return result;
    });
  await waitForImmediate();
  expect(admitted).toBe(false);
  expect(runtime.latestSession().prompts).toHaveLength(0);
  await session.interrupt();
  const followup = await session.startTurn("follow-up after image interrupt");
  const original = await first;
  expect(events).toContainEqual(
    expect.objectContaining({ type: "turn_canceled", turnId: original.turnId }),
  );
  expect(followup.turnId).not.toBe(original.turnId);
  expect(runtime.latestSession().prompts).toEqual([
    { message: "follow-up after image interrupt", imageCount: 0 },
  ]);
});

test("closing OMP during image conversion rejects its pending start", async () => {
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  const session = await client.createSession({ provider: "omp", cwd: process.cwd() });
  const first = session.startTurn([
    {
      type: "image",
      data: Buffer.alloc(16 * 1024 * 1024, 54).toString("base64"),
      mimeType: "image/png",
    },
  ]);
  const rejected = expect(first).rejects.toThrow("closed");
  await waitForImmediate();
  expect(runtime.latestSession().prompts).toHaveLength(0);
  await session.close();
  await rejected;
});

describe("/compact modes", () => {
  const compactCommand = {
    name: "compact",
    source: "builtin",
    subcommands: [
      { name: "soft", description: "Summarize locally", usage: "[focus]" },
      { name: "snapcompact", description: "Archive history onto images" },
    ],
  };
  const loadingRow = { type: "compaction", status: "loading", trigger: "manual" };
  const completedRow = { type: "compaction", status: "completed", trigger: "manual" };

  async function startWithCompactModes() {
    const omp = new OmpHarness();
    omp.queueCommands([compactCommand]);
    await omp.start();
    return omp;
  }

  test("a mode runs OMP's /compact handler and closes the row when compaction ends", async () => {
    const omp = await startWithCompactModes();

    const result = await omp.runCompactTurn("/compact snapcompact", (runtime) => {
      runtime.stats = { contextUsage: { tokens: 2_000, contextWindow: 272_000 } };
      runtime.emit({ type: "manual_compaction_start", mode: "snapcompact" });
      runtime.emit({
        type: "manual_compaction_end",
        aborted: false,
        result: { summary: "", firstKeptEntryId: "entry-9", tokensBefore: 48_210 },
      });
      runtime.emit({ type: "command_output", text: "Compaction complete." });
    });

    expect(result.prompts).toEqual(["/compact snapcompact"]);
    expect(omp.compactRequests()).toEqual([]);
    expect(result.events.map(itemOrType)).toEqual([
      loadingRow,
      { ...completedRow, preTokens: 48_210, postTokens: 2_000 },
      "turn_completed",
    ]);
  });

  test("a skipped mode compaction shows OMP's reason", async () => {
    const omp = await startWithCompactModes();

    const result = await omp.runCompactTurn("/compact soft keep the API notes", (runtime) => {
      runtime.emit({
        type: "manual_compaction_end",
        aborted: false,
        skipped: true,
        errorMessage: "Nothing to compact (session too small)",
      });
    });

    expect(result.prompts).toEqual(["/compact soft keep the API notes"]);
    expect(result.events.map(itemOrType).slice(0, 2)).toEqual([
      loadingRow,
      { ...completedRow, outcome: "failed", reason: "Nothing to compact (session too small)" },
    ]);
  });

  test("an OMP without compaction events ends a mode compaction with its command output", async () => {
    const omp = await startWithCompactModes();

    const result = await omp.runCompactTurn("/compact snapcompact", (runtime) => {
      runtime.emit({ type: "command_output", text: "Compaction failed: provider refused" });
    });

    expect(result.events.map(itemOrType).slice(0, 2)).toEqual([
      loadingRow,
      { ...completedRow, outcome: "failed", reason: "provider refused" },
    ]);
  });

  test.each(["/compact", "/compact keep the failing tests"])(
    "Stop reaches a running %s, which the compact RPC would hold back",
    async (command) => {
      const omp = await startWithCompactModes();
      const runtime = omp.runtime();
      const promptSent = runtime.nextPrompt();
      await omp.startTurn(command);
      await promptSent;
      runtime.emit({ type: "manual_compaction_start" });
      runtime.onAbort = () => {
        runtime.emit({
          type: "manual_compaction_end",
          aborted: true,
          errorMessage: "Compaction cancelled",
        });
      };

      await omp.interrupt();

      expect(runtime.prompts.map((prompt) => prompt.message)).toEqual([command]);
      expect(omp.compactRequests()).toEqual([]);
      expect(omp.timeline()).toEqual([loadingRow, { ...completedRow, outcome: "canceled" }]);
      expect(omp.turnLifecycle().map((event) => event.type)).toEqual(["turn_canceled"]);
    },
  );

  test("Stop before OMP began to compact does not wait for an end that never comes", async () => {
    const omp = await startWithCompactModes();
    const promptSent = omp.runtime().nextPrompt();
    await omp.startTurn("/compact");
    await promptSent;

    await omp.interrupt();

    expect(omp.timeline()).toEqual([loadingRow, { ...completedRow, outcome: "canceled" }]);
  });

  test("/compact during an answer ends the tools it cut off and adds no words of its own", async () => {
    const omp = await startWithCompactModes();
    await omp.startTurn("run it");
    omp.runtime().beginTurn();
    omp.emit({
      type: "tool_execution_start",
      toolCallId: "sleep",
      toolName: "bash",
      args: { command: "sleep 60" },
    });
    const promptSent = omp.runtime().nextPrompt();
    await omp.runOutOfBandCommand("/compact");
    await promptSent;
    omp.emit({ type: "manual_compaction_start" });
    omp.emit({ type: "manual_compaction_end", aborted: false, result: { tokensBefore: 90_000 } });
    omp.emit({ type: "command_output", text: "Context compacted. Tokens: 90000 -> 21000" });

    await vi.waitFor(() =>
      expect(omp.timeline().at(-1)).toEqual({ ...completedRow, preTokens: 90_000 }),
    );
    expect(omp.timeline().filter((item) => item.type === "tool_call")).toEqual([
      expect.objectContaining({ callId: "sleep", status: "running" }),
      expect.objectContaining({ callId: "sleep", status: "canceled" }),
    ]);
    expect(omp.timeline().some((item) => item.type === "assistant_message")).toBe(false);
  });

  test("snapcompact with focus text is refused before anything runs", async () => {
    const omp = await startWithCompactModes();

    const result = await omp.runCompactTurn("/compact snapcompact keep tests");

    expect(result.prompts).toEqual([]);
    expect(omp.compactRequests()).toEqual([]);
    expect(omp.timeline()).toEqual([
      {
        type: "assistant_message",
        text: "[Error] /compact snapcompact does not take focus instructions.",
      },
    ]);
  });
});

describe("OMP catalog model labels", () => {
  test.each([
    {
      name: "keeps slashes and underscores inside a free-text model name",
      model: {
        provider: "llama-swap",
        id: "s-q3fn(p-t)",
        name: "Qwen3.8 Flash Next IQ3_S, prior + tail skip (fastest, ~60-70 tok/s on 0.2.10, 52/56)",
      },
      label: "Qwen3.8 Flash Next IQ3_S, prior + tail skip (fastest, ~60-70 tok/s on 0.2.10, 52/56)",
    },
    {
      name: "keeps a free-text name that ends in a slash-separated word",
      model: {
        provider: "llama-swap",
        id: "ds-strata-6",
        name: "DeepSeek V4.1 Flash 2.25bpw via Strata (full 6 experts, untested, ~5-6 tok/s)",
      },
      label: "DeepSeek V4.1 Flash 2.25bpw via Strata (full 6 experts, untested, ~5-6 tok/s)",
    },
    {
      name: "keeps a colon inside a free-text model name",
      model: {
        provider: "llama-swap",
        id: "qwen3-tail",
        name: "Qwen3 IQ3_S (tail skip: on, 52/56)",
      },
      label: "Qwen3 IQ3_S (tail skip: on, 52/56)",
    },
    {
      name: "keeps an OMP catalog name as it is",
      model: {
        provider: "openrouter",
        id: "anthropic/claude-opus-4.1:batch",
        name: "Claude Opus 4.1 (batch)",
      },
      label: "Claude Opus 4.1 (batch)",
    },
    {
      name: "drops the vendor prefix from an upstream model name",
      model: { provider: "openrouter", id: "openai/gpt-5.5", name: "OpenAI: GPT-5.5" },
      label: "GPT-5.5",
    },
    {
      name: "falls back to the last segment of a path-like id",
      model: { provider: "pioneer", id: "canada-quant/glm_5.2" },
      label: "glm 5.2",
    },
  ])("$name", async ({ model, label }) => {
    const runtime = new FakeOmp();
    runtime.queueSessionSetup((session) => {
      session.models = [model];
    });
    const client = new OmpAgentClient({ logger: createTestLogger(), runtime });

    const catalog = await client.fetchCatalog({
      scope: "workspace",
      cwd: "/workspace/project",
      force: false,
    });

    expect(catalog.models.map((entry) => entry.label)).toEqual([label]);
    expect(catalog.models[0]?.id).toBe(`${model.provider}/${model.id}`);
  });
});

test("OMP catalog sessions skip startup work that agent sessions keep", async () => {
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  const catalogOnlyFlags = ["--no-skills", "--no-session", "--no-title"];

  await client.fetchCatalog({ scope: "workspace", cwd: "/workspace/project", force: false });
  const session = await client.createSession({ provider: "omp", cwd: "/workspace/project" });
  onTestFinished(() => session.close());

  const [catalogLaunch, agentLaunch] = runtime.recordedLaunches;
  expect(catalogLaunch?.argv).toEqual([
    "omp",
    "--mode",
    "rpc-ui",
    "--approval-mode",
    "yolo",
    ...catalogOnlyFlags,
  ]);
  for (const flag of catalogOnlyFlags) {
    expect(agentLaunch?.argv).not.toContain(flag);
  }
});

test("OMP resolves configured command and env for usage discovery and sessions", async () => {
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({
    logger: createTestLogger(),
    runtime,
    runtimeSettings: {
      command: { mode: "replace", argv: ["/custom/bin/omp", "--profile", "broker"] },
      env: {
        OMP_AUTH_BROKER_URL: "http://127.0.0.1:8787",
        OMP_AUTH_BROKER_TOKEN: "test-token",
      },
    },
  });

  const launch = await client.resolveUsageLaunch();
  expect(launch).toMatchObject({
    command: "/custom/bin/omp",
    args: ["--profile", "broker"],
    env: expect.objectContaining({
      OMP_AUTH_BROKER_URL: "http://127.0.0.1:8787",
      OMP_AUTH_BROKER_TOKEN: "test-token",
    }),
  });

  const session = await client.createSession({ provider: "omp", cwd: "/workspace/project" });
  onTestFinished(() => session.close());

  expect(session.usageSession?.()).toMatchObject({
    provider: "omp",
    launch: {
      command: "/custom/bin/omp",
      args: ["--profile", "broker"],
    },
  });
});

test.each([
  {
    label: "leading title record",
    records: [
      {
        type: "title",
        v: 1,
        title: "Release checklist",
        updatedAt: "2026-06-09T00:00:00.000Z",
      },
    ],
    prompt: "Check the build",
    trailing: [],
    expected: "Release checklist",
  },
  {
    label: "session_info name record",
    records: [],
    prompt: "Check the build",
    trailing: [
      {
        type: "session_info",
        id: "name-1",
        parentId: "user-1",
        timestamp: "2026-06-09T00:00:02.000Z",
        name: "Release audit",
      },
    ],
    expected: "Release audit",
  },
  {
    label: "later session_info rename overrides initial title",
    records: [
      {
        type: "title",
        v: 1,
        title: "Release checklist",
        updatedAt: "2026-06-09T00:00:00.000Z",
      },
    ],
    prompt: "Check the build",
    trailing: [
      {
        type: "session_info",
        id: "name-1",
        parentId: "user-1",
        timestamp: "2026-06-09T00:00:02.000Z",
        name: "Release audit",
      },
    ],
    expected: "Release audit",
  },
  {
    label: "explicit title without user prompt",
    records: [
      {
        type: "title",
        v: 1,
        title: "Release checklist",
        updatedAt: "2026-06-09T00:00:00.000Z",
      },
    ],
    prompt: null,
    trailing: [],
    expected: "Release checklist",
  },
  {
    label: "unnamed session falls back to first prompt",
    records: [],
    prompt: "Check the build",
    trailing: [],
    expected: "Check the build",
  },
])(
  "OMP import preserves explicit session title and retains local renames on reload: $label",
  async ({ records, prompt, trailing, expected }) => {
    const workdir = await mkdtemp(path.join(tmpdir(), "paseo-omp-import-title-"));
    onTestFinished(() => rm(workdir, { recursive: true, force: true }));
    const sessionsDir = path.join(workdir, "sessions");
    await mkdir(sessionsDir, { recursive: true });
    const timestamp = "2026-06-09T00:00:00.000Z";
    const sessionFile = path.join(sessionsDir, "2026-06-09T00-00-00_omp-session-1.jsonl");
    const lines = [
      ...records,
      { type: "session", version: 3, id: "omp-session-1", timestamp, cwd: workdir },
      ...(prompt
        ? [
            {
              type: "message",
              id: "user-1",
              parentId: null,
              timestamp,
              message: { role: "user", content: [{ type: "text", text: prompt }] },
            },
          ]
        : []),
      ...trailing,
    ];
    await writeFile(sessionFile, `${lines.map((row) => JSON.stringify(row)).join("\n")}\n`);

    const logger = createTestLogger();
    const omp = new OmpAgentClient({
      logger,
      runtime: new FakeOmp(),
      runtimeSettings: {
        command: { mode: "replace", argv: [process.execPath] },
        env: { PI_CODING_AGENT_DIR: workdir },
      },
    });
    const registry = new AgentStorage(path.join(workdir, "agents"), logger);
    const manager = new AgentManager({ clients: { omp }, registry, logger });

    const [listed] = await omp.listImportableSessions({
      cwd: workdir,
      providerOptions: { sessionDir: sessionsDir },
    });
    expect(listed?.providerHandleId).toBe(sessionFile);

    const imported = await manager.importProviderSession({
      provider: "omp",
      providerHandleId: sessionFile,
      cwd: workdir,
      workspaceId: "ws-omp-import-title",
      providerOptions: { sessionDir: sessionsDir },
    });
    onTestFinished(async () => {
      await manager.closeAgent(imported.id);
      await manager.flush();
      await registry.flush();
    });

    expect((await registry.get(imported.id))?.title).toBe(expected);

    await manager.setTitle(imported.id, "Renamed in Paseo");
    await manager.reloadAgentSession(imported.id);
    expect((await registry.get(imported.id))?.title).toBe("Renamed in Paseo");
  },
);
