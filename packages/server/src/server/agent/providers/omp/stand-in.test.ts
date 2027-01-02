import { writeFile } from "node:fs/promises";
import path from "node:path";
import { setImmediate as waitForImmediate } from "node:timers/promises";

import { describe, expect, onTestFinished, test } from "vitest";

import { createTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentSession, AgentStreamEvent } from "../../agent-sdk-types.js";
import { OmpAgentClient } from "./agent.js";
import type { OmpAgentMessage, OmpModel } from "./rpc-types.js";
import { parseOmpFallbackModels, readOmpSessionStandIn } from "./stand-in.js";
import { FakeOmp, type FakeOmpSession } from "./test-utils/fake-omp.js";

const OPUS: OmpModel = { provider: "anthropic", id: "claude-opus-5-6", name: "Claude Opus 5.6" };
const ASTRA: OmpModel = { provider: "openai-codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra" };
const OPUS_ID = "anthropic/claude-opus-5-6";
const ASTRA_ID = "openai-codex/gpt-6.3-astra";
const STANDING_IN = "Claude Opus 5.6 can't be used right now. GPT-6.3 Astra is standing in.";
const BACK = "Back on Claude Opus 5.6.";
const UNAVAILABLE =
  "Claude Opus 5.6 is not available in OMP right now. Its login may be missing, turned off or paused by a usage limit. This chat waits: turn the login on, or pick another model.";

interface Chat {
  runtime: FakeOmp;
  omp: () => FakeOmpSession;
  session: AgentSession;
  events: AgentStreamEvent[];
  notices: () => string[];
  saved: () => unknown;
}

function chat(runtime: FakeOmp, session: AgentSession): Chat {
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  onTestFinished(() => session.close());
  return {
    runtime,
    omp: () => runtime.latestSession(),
    session,
    events,
    notices: () =>
      events.flatMap((event) =>
        event.type === "timeline" && event.item.type === "notification" ? [event.item.message] : [],
      ),
    saved: () => session.describePersistence()?.metadata?.model,
  };
}

async function openOnOpus(): Promise<Chat> {
  const runtime = new FakeOmp();
  runtime.queueSessionSetup((omp) => {
    omp.state = { ...omp.state, model: OPUS };
  });
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  return chat(
    runtime,
    await client.createSession({ provider: "omp", cwd: process.cwd(), model: OPUS_ID }),
  );
}

// The order OMP 19.9.0 sends a fallback in.
async function fallBack(open: Chat): Promise<void> {
  open.omp().state = { ...open.omp().state, model: ASTRA };
  open.omp().emit({ type: "model_changed" });
  open.omp().emit({
    type: "retry_fallback_applied",
    from: `${OPUS_ID}:medium`,
    to: ASTRA_ID,
    role: "default",
  });
  await waitForImmediate();
}

async function reply(open: Chat, model: OmpModel, stopReason = "stop"): Promise<void> {
  const message: OmpAgentMessage = {
    role: "assistant",
    content: [],
    provider: model.provider,
    model: model.id,
    stopReason,
  };
  open.omp().emit({ type: "message_start", message });
  open.omp().emit({ type: "message_end", message });
  await waitForImmediate();
}

async function sessionFile(entries: object[]): Promise<{ dir: string; file: string }> {
  const dir = await createTempDir("paseo-omp-stand-in-");
  const file = path.join(dir, "session.jsonl");
  const rows = [{ type: "session", id: "stand-in", cwd: dir }, ...entries];
  await writeFile(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
  return { dir, file };
}

const FELL_BACK = {
  type: "model_change",
  model: ASTRA_ID,
  resolvedModelIsFallback: true,
  fallback: { from: `${OPUS_ID}:medium` },
};
const ASTRA_REPLY = {
  type: "message",
  message: {
    role: "assistant",
    content: [{ type: "text", text: "done" }],
    provider: ASTRA.provider,
    model: ASTRA.id,
    stopReason: "stop",
  },
};

function toolResult(bytes: number): object {
  return {
    type: "message",
    message: { role: "toolResult", content: [{ type: "text", text: "x".repeat(bytes) }] },
  };
}

async function resume(runtime: FakeOmp, saved: { dir: string; file: string }): Promise<Chat> {
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  return chat(
    runtime,
    await client.resumeSession({
      provider: "omp",
      sessionId: "stand-in",
      nativeHandle: saved.file,
      metadata: { cwd: saved.dir, model: OPUS_ID },
    }),
  );
}

describe("OMP stand-in models", () => {
  test("says once who is standing in, and keeps the chat's model", async () => {
    const open = await openOnOpus();

    await fallBack(open);
    open.omp().emit({ type: "retry_fallback_succeeded", model: `${ASTRA_ID}:medium` });
    await fallBack(open);
    await reply(open, ASTRA);

    expect(open.notices()).toEqual([STANDING_IN]);
    expect(open.saved()).toBe(OPUS_ID);
    expect((await open.session.getRuntimeInfo()).model).toBe(ASTRA_ID);
    expect(open.events.filter((event) => event.type === "model_changed")).toEqual(
      expect.arrayContaining([expect.objectContaining({ configuredModel: OPUS_ID })]),
    );
  });

  test("says it is back when the chat's model answers, not when it fails again", async () => {
    const open = await openOnOpus();
    await fallBack(open);

    await reply(open, OPUS, "error");
    expect(open.notices()).toEqual([STANDING_IN]);

    await reply(open, OPUS);
    await reply(open, OPUS);
    expect(open.notices()).toEqual([STANDING_IN, BACK]);
  });

  test("saves a model the user picks while a stand-in works", async () => {
    const open = await openOnOpus();
    await fallBack(open);
    open.omp().setModelResult = ASTRA;

    await open.session.setModel?.(ASTRA_ID);
    await reply(open, ASTRA);
    await reply(open, OPUS);

    expect(open.saved()).toBe(ASTRA_ID);
    expect(open.notices()).toEqual([STANDING_IN]);
  });

  test("saves a model picked by typing /model into the chat", async () => {
    const open = await openOnOpus();
    open.omp().promptAck = { requestId: "slash" };
    const sent = open.omp().nextPrompt();
    const done = open.session.run(`/model ${ASTRA_ID}`);
    await sent;
    await waitForImmediate();

    open.omp().state = { ...open.omp().state, model: ASTRA };
    open.omp().emit({ type: "model_changed" });
    open.omp().emit({ type: "prompt_result", id: "slash", agentInvoked: false });
    await done;

    expect(open.saved()).toBe(ASTRA_ID);
    expect(open.events).toContainEqual(
      expect.objectContaining({ type: "model_changed", configuredModel: ASTRA_ID }),
    );
  });

  test("stops in plain words when OMP has no login left to try", async () => {
    const open = await openOnOpus();
    open.omp().promptAck = { requestId: "rejected" };
    const sent = open.omp().nextPrompt();
    const done = open.session.run("hello");
    await sent;
    await waitForImmediate();

    open.omp().emit({
      type: "prompt_result",
      id: "rejected",
      agentInvoked: false,
      status: "error",
      error: { message: "No API key found for anthropic.\n\nUse /login." },
    });

    await expect(done).rejects.toThrow(UNAVAILABLE);
  });

  test("starts a chat whose model OMP no longer has on the first of the list it still has", async () => {
    const runtime = new FakeOmp();
    runtime.removeModel(OPUS_ID);
    runtime.fallbackModels = [ASTRA_ID, "mistral/mistral-5-flash"];
    const open = await resume(runtime, await sessionFile([]));

    expect(runtime.recordedLaunches.at(-1)?.model).toBe(`${ASTRA_ID},mistral/mistral-5-flash`);
    // A resumed session shows nothing live before its next prompt.
    await open.session.startTurn("go");
    await reply(open, ASTRA);
    await reply(open, ASTRA);

    expect(open.notices()).toEqual([
      "claude-opus-5-6 can't be used right now. gpt-6.3-astra is standing in.",
    ]);
    expect(open.saved()).toBe(OPUS_ID);
  });

  test("stops when OMP no longer has the chat's model and there is no list", async () => {
    const runtime = new FakeOmp();
    runtime.removeModel(OPUS_ID);

    await expect(resume(runtime, await sessionFile([]))).rejects.toThrow(
      "claude-opus-5-6 is not available in OMP right now.",
    );
    expect(runtime.recordedLaunches).toHaveLength(1);
  });

  test("still knows after a restart that a stand-in was answering", async () => {
    const runtime = new FakeOmp();
    runtime.queueSessionSetup((omp) => {
      omp.state = { ...omp.state, model: OPUS };
    });
    const open = await resume(runtime, await sessionFile([FELL_BACK, ASTRA_REPLY]));

    expect(runtime.recordedLaunches[0]?.model).toBe(OPUS_ID);
    await open.session.startTurn("go");
    await reply(open, OPUS);

    expect(open.notices()).toEqual([BACK]);
  });

  test("imports a chat a stand-in last answered as set to its own model", async () => {
    const saved = await sessionFile([FELL_BACK, ASTRA_REPLY]);
    const runtime = new FakeOmp();
    const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
    const config = { provider: "omp", cwd: saved.dir };

    const imported = await client.importSession(
      { providerHandleId: saved.file, cwd: saved.dir },
      { config, storedConfig: config },
    );
    onTestFinished(() => imported.session.close());

    expect(imported.chosenModel).toBe(OPUS_ID);
    expect(runtime.recordedLaunches[0]?.model).toBe(OPUS_ID);
  });

  test("finds a stand-in recorded behind a line larger than one read", async () => {
    const saved = await sessionFile([FELL_BACK, toolResult(300_000), ASTRA_REPLY]);

    const recorded = await readOmpSessionStandIn(saved.file, OPUS_ID);

    expect(recorded.standIn).toEqual({ for: OPUS_ID, model: ASTRA_ID });
    expect(recorded.lastReplyModel).toBe(ASTRA_ID);
  });

  test("reads a long reply whole, with characters split between reads", async () => {
    const longReply = {
      ...ASTRA_REPLY,
      message: { ...ASTRA_REPLY.message, content: [{ type: "text", text: "é€🙂".repeat(30_000) }] },
    };
    const saved = await sessionFile([FELL_BACK, longReply]);

    const recorded = await readOmpSessionStandIn(saved.file, OPUS_ID);

    expect(recorded.lastReplyModel).toBe(ASTRA_ID);
    expect(recorded.standIn).toEqual({ for: OPUS_ID, model: ASTRA_ID });
  });

  test("stands in for the chat's model after a second fallback", async () => {
    const second = {
      type: "model_change",
      model: "mistral/mistral-5-flash",
      resolvedModelIsFallback: true,
      fallback: { from: ASTRA_ID },
    };
    const saved = await sessionFile([FELL_BACK, ASTRA_REPLY, toolResult(100_000), second]);
    const expected = { for: OPUS_ID, model: "mistral/mistral-5-flash" };

    expect((await readOmpSessionStandIn(saved.file, OPUS_ID)).standIn).toEqual(expected);
    expect((await readOmpSessionStandIn(saved.file)).standIn).toEqual(expected);
  });

  test("reads only the end of a chat its own model last answered", async () => {
    const opusReply = {
      type: "message",
      message: { role: "assistant", provider: OPUS.provider, model: OPUS.id, stopReason: "stop" },
    };
    const older = Array.from({ length: 40 }, () => toolResult(50_000));
    const saved = await sessionFile([FELL_BACK, ...older, opusReply]);

    const recorded = await readOmpSessionStandIn(saved.file, OPUS_ID);

    expect(recorded.standIn).toBeNull();
    expect(recorded.lastReplyModel).toBe(OPUS_ID);
    expect(recorded.bytesRead).toBeLessThanOrEqual(64 * 1024);
  });

  test("stops looking back in a chat with no chosen model", async () => {
    const older = Array.from({ length: 36 }, () => toolResult(1024 * 1024));
    const saved = await sessionFile([FELL_BACK, ...older, ASTRA_REPLY]);

    const recorded = await readOmpSessionStandIn(saved.file);

    expect(recorded.standIn).toBeNull();
    expect(recorded.bytesRead).toBeLessThan(34 * 1024 * 1024);
  });

  test("keeps a fallback it saw before it stopped looking back", async () => {
    const older = Array.from({ length: 36 }, () => toolResult(1024 * 1024));
    const saved = await sessionFile([...older, FELL_BACK, ASTRA_REPLY]);

    const recorded = await readOmpSessionStandIn(saved.file);

    expect(recorded.standIn).toEqual({ for: OPUS_ID, model: ASTRA_ID });
  });

  test("reads the chain for the model, else the default one, without wildcards", () => {
    const output = JSON.stringify({
      value: { default: [ASTRA_ID, "kiro/*"], [OPUS_ID]: ["mistral/mistral-5-flash"] },
    });

    expect(parseOmpFallbackModels(output, OPUS_ID)).toEqual(["mistral/mistral-5-flash"]);
    expect(parseOmpFallbackModels(output, "other/model")).toEqual([ASTRA_ID]);
    expect(parseOmpFallbackModels(JSON.stringify({ value: {} }), OPUS_ID)).toEqual([]);
  });
});
