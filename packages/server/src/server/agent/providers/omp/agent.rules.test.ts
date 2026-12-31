import path from "node:path";
import { writeFile } from "node:fs/promises";
import type * as TimersPromises from "node:timers/promises";
import { setImmediate as waitForImmediate } from "node:timers/promises";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constant,
  constantFrom,
  integer,
  oneof,
  option,
  record,
  string,
} from "fast-check";
import { expect, onTestFinished, test, vi } from "vitest";

import type { AgentSession, AgentStreamEvent, AgentTimelineItem } from "../../agent-sdk-types.js";
import { isolatePaseoHome } from "../../../../test-utils/isolated-paseo-home.js";
import { createTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { OmpAgentClient } from "./agent.js";
import { FakeOmp } from "./test-utils/fake-omp.js";
import { OmpHarness } from "./test-utils/omp-harness.js";

// Paseo waits a little between looks for a message OMP has not saved yet. Here each wait is over
// at once, so a test decides by the look, not by the clock.
vi.mock("node:timers/promises", async (original) => ({
  ...(await original<typeof TimersPromises>()),
  setTimeout: async () => undefined,
}));

isolatePaseoHome();

/** Lets OMP and Paseo exchange messages until `condition` holds. */
async function until(condition: () => boolean, what: string): Promise<void> {
  for (let round = 0; round < 200; round += 1) {
    if (condition()) return;
    await waitForImmediate();
  }
  expect(condition(), `Never happened: ${what}`).toBe(true);
}

function ofType<Type extends AgentTimelineItem["type"]>(
  items: AgentTimelineItem[],
  type: Type,
): Array<Extract<AgentTimelineItem, { type: Type }>> {
  return items.filter(
    (item): item is Extract<AgentTimelineItem, { type: Type }> => item.type === type,
  );
}

test("rule: a reopened chat shows how full its context is before I send anything", async () => {
  const file = path.join(await createTempDir("paseo-omp-usage-"), "session.jsonl");
  await writeFile(file, `${JSON.stringify({ type: "session" })}\n`);
  const usage = record({
    tokens: integer({ min: 0, max: 2_000_000 }),
    contextWindow: integer({ min: 1, max: 2_000_000 }),
  });
  await assertProperty(
    asyncProperty(usage, async (contextUsage) => {
      const runtime = new FakeOmp();
      runtime.queueSessionSetup((omp) => {
        omp.stats = { contextUsage };
      });
      const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
      const session = await client.resumeSession({
        provider: "omp",
        sessionId: "omp-session-1",
        nativeHandle: file,
        metadata: { cwd: "/tmp" },
      });
      const shown: AgentStreamEvent[] = [];
      session.subscribe((event) => shown.push(event));
      await waitForImmediate();
      await session.close();

      expect(shown).toContainEqual(
        expect.objectContaining({
          type: "usage_updated",
          usage: expect.objectContaining({
            contextWindowUsedTokens: contextUsage.tokens,
            contextWindowMaxTokens: contextUsage.contextWindow,
          }),
        }),
      );
    }),
  );
});

test("rule: a chat always opens again, and once I have written in it, it is the same conversation", async () => {
  const step = constantFrom("write", "reopen", "switch mode");
  await assertProperty(
    asyncProperty(array(step, { minLength: 1, maxLength: 6 }), async (steps) => {
      const runtime = new FakeOmp();
      const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
      let session: AgentSession = await client.createSession({
        provider: "omp",
        cwd: "/tmp",
        modeId: "full",
      });
      let written: string | undefined;
      for (const action of steps) {
        if (action === "write") {
          const sent = runtime.latestSession().nextPrompt();
          const reply = session.run("hello");
          await sent;
          runtime.latestSession().beginTurn();
          runtime.latestSession().acceptPrompt("hello");
          runtime.latestSession().streamAssistantText("hi");
          runtime.latestSession().finishTurn();
          await reply;
          written = session.describePersistence()?.nativeHandle;
        } else if (action === "switch mode") {
          await session.setMode((await session.getCurrentMode()) === "ask" ? "full" : "ask");
        } else {
          const handle = session.describePersistence();
          if (!handle) throw new Error("The chat has nothing to reopen it from");
          await session.close();
          session = await client.resumeSession(handle);
        }
        if (written) expect(session.describePersistence()?.nativeHandle).toBe(written);
      }
      await session.close();
    }),
  );
});

test("rule: a skill installed while a chat runs is in its / menu five seconds later", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const step = oneof(
    record({ do: constant("install" as const) }),
    record({ do: constant("wait" as const), ms: integer({ min: 0, max: 8_000 }) }),
    // Typing / again and again to see if it is there yet, faster than the list may be reused.
    record({
      do: constant("keep looking" as const),
      times: integer({ min: 1, max: 8 }),
      ms: integer({ min: 0, max: 4_900 }),
    }),
  );
  await assertProperty(
    asyncProperty(array(step, { maxLength: 12 }), async (steps) => {
      const omp = new OmpHarness();
      omp.queueCommands([]);
      await omp.start();
      const installed: Array<{ name: string; at: number }> = [];
      const lastLook = { do: "keep looking" as const, times: 1, ms: 0 };
      for (const action of [...steps, lastLook]) {
        if (action.do === "install") {
          const name = `skill-${installed.length}`;
          installed.push({ name, at: Date.now() });
          omp.runtime().commands = installed.map((skill) => ({
            name: skill.name,
            source: "skill",
          }));
        } else if (action.do === "wait") {
          vi.setSystemTime(Date.now() + action.ms);
        } else {
          for (let look = 0; look < action.times; look += 1) {
            const names = (await omp.commands()).map((command) => command.name);
            const due = installed.filter(({ at }) => Date.now() - at >= 5_000);
            expect(names).toEqual(expect.arrayContaining(due.map(({ name }) => name)));
            vi.setSystemTime(Date.now() + action.ms);
          }
        }
      }
      await omp.close();
    }),
  );
});

test("rule: /compact shows one row that ends, and says why when it did not work", async () => {
  // How this OMP says a compaction is over: it answers the request, sends an event, or, before it
  // had that event, only prints it.
  const ending = constantFrom("answer", "event", "words");
  const failure = option(constantFrom("Nothing to compact", "Đã huỷ", "x".repeat(5_000)));
  await assertProperty(
    asyncProperty(
      ending,
      array(failure, { minLength: 1, maxLength: 3 }),
      boolean(),
      async (endsWith, runs, dies) => {
        const omp = new OmpHarness();
        const subcommands = endsWith === "answer" ? [] : [{ name: "soft" }];
        omp.queueCommands([{ name: "compact", source: "builtin", subcommands }]);
        await omp.start();
        const rows = () => ofType(omp.timeline(), "compaction");
        const compact = async () => {
          omp.configureCompact({ hold: true });
          const promptSent = omp.runtime().nextPrompt();
          await omp.startTurn(endsWith === "answer" ? "/compact" : "/compact soft");
          if (endsWith !== "answer") await promptSent;
        };
        for (const [index, why] of runs.entries()) {
          await compact();
          const runtime = omp.runtime();
          if (endsWith === "answer") {
            runtime.compactError = why === null ? null : new Error(why);
            runtime.finishHeldCompact();
          } else if (endsWith === "event") {
            const result = { summary: "", firstKeptEntryId: "entry-1", tokensBefore: 48_210 };
            const outcome = why === null ? { result } : { errorMessage: why };
            runtime.emit({ type: "manual_compaction_end", aborted: false, ...outcome });
          } else {
            const text = why === null ? "Compaction complete." : `Compaction failed: ${why}`;
            runtime.emit({ type: "command_output", text });
          }
          await until(() => omp.completedTurnCount() > index, "the turn ends");
          expect(rows()).toHaveLength(2 * index + 2);
          const [first, end] = rows().slice(-2);
          expect(first.status).toBe("loading");
          expect(end.status).toBe("completed");
          expect({ outcome: end.outcome, reason: end.reason }).toEqual(
            why === null ? {} : { outcome: "failed", reason: expect.stringContaining(why) },
          );
        }
        if (dies) {
          await compact();
          omp.processExit("OMP RPC process exited\n", { code: 1, signal: null });
          // A dead process fails the request that was open.
          if (endsWith === "answer") await omp.runtime().abort();
          await until(() => rows().length === 2 * runs.length + 2, "the row ends when OMP dies");
          const reason = expect.stringContaining("process exited");
          expect(rows().at(-1)).toMatchObject({ status: "completed", outcome: "failed", reason });
        }
        await omp.close();
      },
    ),
  );
});

test("rule: a chat with a goal keeps working until the goal rests, however many runs that takes", async () => {
  // How many times Paseo asks OMP before each next run starts.
  const looks = array(integer({ min: 1, max: 3 }), { maxLength: 4 });
  const ending = constantFrom("reached", "paused", "dropped");
  await assertProperty(
    asyncProperty(looks, ending, async (runs, end) => {
      const waiting: Array<() => void> = [];
      const omp = new OmpHarness({
        providerIdleScheduler: {
          waitForRetry: () => new Promise<void>((resolve) => waiting.push(resolve)),
        },
      });
      await omp.start();
      await omp.runOutOfBandCommand("/goal ship it");
      omp.reportProviderState({ isSettled: false });
      const { completion } = await omp.startPromptUntilProviderIdle("go", "run", {
        isStreaming: false,
        isCompacting: false,
      });
      const runtime = omp.runtime();
      for (const [index, count] of runs.entries()) {
        for (let look = 0; look < count; look += 1) {
          await until(() => waiting.length > 0, "Paseo asks OMP again");
          expect(omp.completedTurnCount()).toBe(0);
          waiting.shift()?.();
        }
        await until(() => waiting.length > 0, "Paseo asks OMP again");
        runtime.emit({ type: "agent_start" });
        runtime.beginTurn();
        runtime.streamAssistantText("run", `omp-assistant-${index + 2}`);
        waiting.shift()?.();
        runtime.finishTurn();
      }
      await until(() => waiting.length > 0, "Paseo asks OMP again");
      expect(omp.completedTurnCount()).toBe(0);

      if (end === "reached") omp.reportProviderState({ isSettled: true });
      else await runtime.goal({ op: end === "paused" ? "pause" : "drop" });
      for (const retry of waiting.splice(0)) retry();
      await completion;
      expect(omp.completedTurnCount()).toBe(1);
      expect(omp.turnFailures()).toEqual([]);
      await omp.close();
    }),
  );
});

test("rule: Rewind on a message goes to that message, even when I sent the same words before", async () => {
  const message = record({
    // OMP keeps the parts of one message joined with nothing between them.
    parts: array(constantFrom("continue", "ok", "Tiếp đi 🙏", "a\nb"), {
      minLength: 1,
      maxLength: 2,
    }),
    // OMP saves a message after it shows it: how many looks pass before it is there.
    savedAfter: integer({ min: 0, max: 3 }),
  });
  // What I sent before this start of the chat.
  const older = array(constantFrom("continue", "ok", "Tiếp đi 🙏", "a\nb"), { maxLength: 3 });
  await assertProperty(
    asyncProperty(
      older,
      array(message, { minLength: 1, maxLength: 5 }),
      async (before, messages) => {
        const omp = new OmpHarness();
        await omp.start();
        const runtime = omp.runtime();
        const saved = before.map((text, index) => ({ entryId: `older-${index}`, text }));
        let unsaved: { entryId: string; text: string; looks: number } | null = null;
        runtime.getBranchMessages = async () => {
          if (unsaved) {
            if (unsaved.looks === 0) {
              saved.push({ entryId: unsaved.entryId, text: unsaved.text });
              unsaved = null;
            } else unsaved.looks -= 1;
          }
          return [...saved];
        };
        const echoes = () => ofType(omp.timeline(), "user_message");
        for (const [index, { parts, savedAfter }] of messages.entries()) {
          await omp.requireStartTurn(parts.join("\n\n"));
          runtime.beginTurn();
          unsaved = { entryId: `entry-${index}`, text: parts.join(""), looks: savedAfter };
          runtime.emit({
            type: "message_end",
            message: { role: "user", content: parts.map((text) => ({ type: "text", text })) },
          });
          await until(() => echoes().length > index, "my message shows in the chat");
          runtime.streamAssistantText("done", `omp-assistant-${index}`);
          runtime.finishTurn();
          await until(() => omp.completedTurnCount() > index, "the turn ends");
        }
        expect(echoes().map((echo) => echo.messageId)).toEqual(
          messages.map((_, index) => `entry-${index}`),
        );
        await omp.close();
      },
    ),
  );
});

test("rule: an answer goes on after the agent's process dies, twice, and then the chat says so in plain words", async () => {
  const exit = oneof(
    record({ code: integer({ min: 0, max: 255 }), signal: constant(null) }),
    record({ code: constant(null), signal: constantFrom("SIGKILL", "SIGSEGV", "SIGABRT") }),
    record({ code: constant(null), signal: constant(null) }),
  );
  const crash = record({ exit, stderr: string(), before: constantFrom("", "một ", "part ") });
  await assertProperty(
    asyncProperty(array(crash, { maxLength: 4 }), async (crashes) => {
      const omp = new OmpHarness();
      await omp.start();
      await omp.requireStartTurn("build it");
      omp.runtime().beginTurn();
      for (const [index, { exit: how, stderr, before }] of crashes.slice(0, 3).entries()) {
        if (before) omp.runtime().streamAssistantText(before, `omp-assistant-${index}`);
        omp.processExit(`OMP RPC process exited\n${stderr}`, how);
        if (index === 2) break;
        await until(() => omp.runtime().resumeRequests === 1, "OMP continues the answer");
        await waitForImmediate();
        omp.runtime().beginTurn();
      }
      const survives = crashes.length <= 2;
      if (survives) {
        omp.runtime().streamAssistantText("done", "omp-assistant-last");
        omp.runtime().finishTurn();
        await until(() => omp.completedTurnCount() === 1, "the answer ends");
      }

      const said = ofType(omp.timeline(), "assistant_message").map((item) => item.text);
      const streamed = crashes.slice(0, 3).map(({ before }) => before);
      expect(said.join("")).toBe([...streamed, survives ? "done" : ""].join(""));
      const notices = ofType(omp.timeline(), "notification").map((item) => item.message);
      expect(notices).toHaveLength(Math.min(crashes.length, 2));
      expect(omp.turnFailures()).toHaveLength(survives ? 0 : 1);
      for (const words of [...notices, ...omp.turnFailures()]) {
        expect(words).toMatch(/^The agent's process /);
        expect(words).not.toContain("OMP");
      }
      await omp.close();
    }),
  );
});
