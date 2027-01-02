import { expect, test } from "vitest";
import type { AgentTimelineItem } from "../../agent-sdk-types.js";
import { isolatePaseoHome } from "../../../../test-utils/isolated-paseo-home.js";
import type { OmpAgentMessage } from "./rpc-types.js";
import { OmpHarness } from "./test-utils/omp-harness.js";

isolatePaseoHome();

const TODOS = [
  { content: "Check on the phone", status: "pending" as const },
  { content: "Merge", status: "in_progress" as const },
];

async function startRun() {
  const omp = new OmpHarness();
  await omp.start();
  const { outcome } = await omp.startAcceptedPrompt("is it safe?");
  const runtime = omp.runtime();
  let replies = 0;
  return {
    omp,
    runtime,
    outcome,
    say(text: string, stopReason = "stop") {
      replies += 1;
      const message: OmpAgentMessage = {
        role: "assistant",
        content: text ? [{ type: "text", text }] : [],
        responseId: `reply-${replies}`,
        stopReason,
      };
      if (text) runtime.streamAssistantText(text, `reply-${replies}`);
      else runtime.emit({ type: "message_start", message });
      runtime.emit({ type: "message_end", message });
    },
    remind() {
      runtime.emit({ type: "todo_reminder", todos: TODOS, attempt: 1, maxAttempts: 3 });
    },
    goOn() {
      runtime.finishTurn(undefined, { isTerminal: false });
      runtime.emit({ type: "agent_start" });
      runtime.beginTurn();
    },
  };
}

function rows(items: AgentTimelineItem[]): string[] {
  return items.flatMap((item) => {
    if (item.type === "assistant_message") return [item.text];
    if (item.type === "user_message") return [`user: ${item.text}`];
    if (item.type !== "tool_call" || item.name !== "turn_continued") return [];
    return item.detail.type === "plain_text" ? [`[${item.detail.label}]`] : [];
  });
}

test("marks where OMP's to-do reminder went on after a finished answer, once per reminder", async () => {
  const run = await startRun();
  run.say("Yes, it is safe.");
  run.remind();
  run.goOn();
  run.say("Both need you.");
  run.remind();
  run.goOn();
  run.say("Still waiting.");
  run.runtime.finishTurn();
  await expect(run.outcome).resolves.toBe("resolved");

  expect(rows(run.omp.timeline())).toEqual([
    "user: is it safe?",
    "Yes, it is safe.",
    "[2 open to-dos]",
    "Both need you.",
    "[2 open to-dos]",
    "Still waiting.",
  ]);
  const marks = run.omp
    .timeline()
    .filter((item) => item.type === "tool_call" && item.name === "turn_continued");
  expect(new Set(marks.map((item) => item.type === "tool_call" && item.callId)).size).toBe(2);
  expect(marks[0]).toMatchObject({
    status: "completed",
    metadata: { synthetic: true, source: "omp_turn_continued" },
  });
  // The reminder keeps one Paseo turn, which is why the app needs the mark.
  expect(run.omp.completedTurnCount()).toBe(1);
});

test("marks another reason to go on in general words", async () => {
  const run = await startRun();
  run.say("The plan is ready.");
  run.goOn();
  run.say("Saved it.");
  run.runtime.finishTurn();
  await run.outcome;
  expect(rows(run.omp.timeline())).toEqual([
    "user: is it safe?",
    "The plan is ready.",
    "[Went on by itself]",
    "Saved it.",
  ]);
});

test.each([
  ["words before a tool call", "Let me look.", "toolUse"],
  ["a reply that failed and is tried again", "The cause", "error"],
  ["a reply that was cut off", "The cause", "aborted"],
  ["an empty reply", "", "stop"],
])("does not mark %s", async (_name, text, stopReason) => {
  const run = await startRun();
  run.say(text, stopReason);
  run.goOn();
  run.say("Yes, it is safe.");
  run.runtime.finishTurn();
  await run.outcome;
  expect(rows(run.omp.timeline()).filter((row) => row.startsWith("["))).toEqual([]);
});

test("does not mark a queued message of a person", async () => {
  const run = await startRun();
  run.say("Yes, it is safe.");
  run.runtime.finishTurn(undefined, { isTerminal: false });
  run.runtime.emit({ type: "agent_start" });
  run.runtime.beginTurn();
  run.runtime.acceptPrompt("and the phone?", "user-2");
  run.say("That one is open.");
  run.runtime.finishTurn();
  await run.outcome;
  expect(rows(run.omp.timeline())).toEqual([
    "user: is it safe?",
    "Yes, it is safe.",
    "user: and the phone?",
    "That one is open.",
  ]);
});

test("does not mark an answer that only a background job follows: that is a turn of its own", async () => {
  const run = await startRun();
  run.say("The build runs, I report when it ends.");
  run.runtime.state = {
    ...run.runtime.state,
    isStreaming: false,
    isCompacting: false,
    hasPendingAsyncWork: true,
    isSettled: false,
  };
  run.runtime.finishTurn(undefined, { isTerminal: false, awaitingAsyncWork: true });
  await expect(run.outcome).resolves.toBe("resolved");
  run.runtime.state = { ...run.runtime.state, hasPendingAsyncWork: false, isSettled: true };
  run.runtime.emit({ type: "agent_start" });
  run.runtime.beginTurn();
  run.say("The build is green.");
  run.runtime.finishTurn();
  await expect.poll(() => run.omp.completedTurnCount(), { timeout: 10_000 }).toBe(2);
  expect(rows(run.omp.timeline())).toEqual([
    "user: is it safe?",
    "The build runs, I report when it ends.",
    "The build is green.",
  ]);
});

test("leaves no mark when the run ends before another reply", async () => {
  const run = await startRun();
  run.say("Yes, it is safe.");
  run.remind();
  run.runtime.finishTurn();
  await run.outcome;
  await run.omp.runAutonomousTurn("A later turn.");
  expect(rows(run.omp.timeline())).toEqual([
    "user: is it safe?",
    "Yes, it is safe.",
    "A later turn.",
  ]);
});
