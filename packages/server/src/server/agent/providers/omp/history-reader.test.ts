import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, expect, test, vi } from "vitest";

import { createTempDir } from "../../../../test-utils/temp-dir.js";
import { isolatePaseoHome } from "../../../../test-utils/isolated-paseo-home.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import { limitAgentTimelineItemContent } from "../../agent-timeline-content.js";
import { streamOmpHistoryWithTodos } from "./history-reader.js";
import { streamOmpHistory, type OmpHistoryReplay } from "./history.js";

isolatePaseoHome();
afterEach(() => vi.restoreAllMocks());

/** 200 turns whose tool output makes the file 6 MB, with one record of 2 MB. */
async function longSession(): Promise<string> {
  const directory = await createTempDir("paseo-omp-long-history-");
  const sessionFile = join(directory, "session.jsonl");
  const message = (id: string, value: Record<string, unknown>) => ({
    type: "message",
    id,
    timestamp: "2026-12-30T08:00:00.000Z",
    message: value,
  });
  const entries = Array.from({ length: 200 }, (_, turn) => [
    message(`ask-${turn}`, { role: "user", content: `ask ${turn}` }),
    message(`call-${turn}`, {
      role: "assistant",
      content: [
        { type: "text", text: `answer ${turn}` },
        { type: "toolCall", id: `tool-${turn}`, name: "bash", arguments: { command: "ls" } },
      ],
    }),
    message(`result-${turn}`, {
      role: "toolResult",
      toolName: "bash",
      toolCallId: `tool-${turn}`,
      content: [{ type: "text", text: "Đã xong\n".repeat(turn === 7 ? 200_000 : 2000) }],
    }),
  ]).flat();
  entries.push(
    message("todo", {
      role: "toolResult",
      toolName: "todo",
      toolCallId: "todo",
      content: [{ type: "text", text: "saved" }],
      details: { phases: [{ name: "Tasks", tasks: [{ content: "Ship", status: "pending" }] }] },
    }),
  );
  const lines = entries.map((entry, index) =>
    JSON.stringify({ ...entry, parentId: entries[index - 1]?.id ?? null }),
  );
  await writeFile(sessionFile, lines.join("\n"));
  return sessionFile;
}

async function readAll(
  history: AsyncGenerator<AgentStreamEvent, OmpHistoryReplay>,
): Promise<{ events: AgentStreamEvent[]; replay: OmpHistoryReplay }> {
  const events: AgentStreamEvent[] = [];
  for (;;) {
    const next = await history.next();
    if (next.done) return { events, replay: next.value };
    events.push(next.value);
  }
}

test("a long history is read on another thread and replays the same", async () => {
  const sessionFile = await longSession();
  const input = { sessionFile, provider: "omp" };
  const direct = await readAll(streamOmpHistory(input));

  const parse = vi.spyOn(JSON, "parse");
  const { events, replay } = await readAll(
    streamOmpHistoryWithTodos({ ...input, readTodos: ({ todo }) => (todo ? [todo] : []) }),
  );
  const parsed = parse.mock.calls.length;

  expect(parsed).toBe(0);
  expect(replay).toEqual(direct.replay);
  expect(replay.todo).toMatchObject({ type: "todo", items: [{ text: "Ship" }] });
  const { lastTimelineTimestamp: timestamp, todo: item } = direct.replay;
  for (const event of direct.events) {
    if (event.type === "timeline") event.item = limitAgentTimelineItemContent(event.item);
  }
  expect(events).toEqual([
    ...direct.events,
    { type: "timeline", provider: "omp", item, timestamp },
  ]);
  expect(events.length).toBeGreaterThan(800);
});

test("a short history whose subagent wrote a long one is read on another thread", async () => {
  const transcript = await longSession();
  const sessionFile = join(await createTempDir("paseo-omp-short-history-"), "session.jsonl");
  await mkdir(sessionFile.replace(".jsonl", ""));
  await rename(transcript, sessionFile.replace(".jsonl", "/Builder.jsonl"));
  const messages = [
    { role: "assistant", content: [{ type: "toolCall", id: "t", name: "task", arguments: {} }] },
    {
      role: "toolResult",
      toolName: "task",
      toolCallId: "t",
      content: [{ type: "text", text: "done" }],
      details: { results: [{ id: "Builder", exitCode: 0 }] },
    },
  ];
  const lines = messages.map((message, index) =>
    JSON.stringify({ type: "message", id: `${index}`, parentId: index ? "0" : null, message }),
  );
  await writeFile(sessionFile, lines.join("\n"));

  const parse = vi.spyOn(JSON, "parse");
  const { events } = await readAll(
    streamOmpHistoryWithTodos({ sessionFile, provider: "omp", readTodos: () => [] }),
  );

  expect(parse).not.toHaveBeenCalled();
  const childEvents = events.filter((event) => event.type === "provider_subagent");
  expect(childEvents.length).toBeGreaterThan(800);
});

test("a long history that cannot be read fails, and one left halfway ends its thread", async () => {
  const sessionFile = await longSession();
  const read = () =>
    streamOmpHistoryWithTodos({ sessionFile, provider: "omp", readTodos: () => [] });

  const terminate = vi.spyOn(Worker.prototype, "terminate");
  for await (const event of read()) {
    expect(event).toMatchObject({ item: { type: "user_message", text: "ask 0" } });
    break;
  }
  expect(terminate).toHaveBeenCalledOnce();

  await chmod(sessionFile, 0o000);
  await expect(readAll(read())).rejects.toThrow("EACCES");
});
