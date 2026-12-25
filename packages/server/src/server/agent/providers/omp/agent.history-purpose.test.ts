import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  oneof,
  record,
  string,
} from "fast-check";
import { expect, test } from "vitest";

import { createTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentPersistenceHandle, AgentStreamEvent } from "../../agent-sdk-types.js";
import { OmpAgentClient } from "./agent.js";
import { FakeOmp } from "./test-utils/fake-omp.js";

test("archived OMP history replays messages and todos without leaving a runtime", async () => {
  // The todo snapshot comes last; it must carry the session's time, not the time of this
  // replay, or the last turn's footer reads "Worked for <days>" ending now.
  const directory = await mkdtemp(join(tmpdir(), "paseo-omp-history-purpose-"));
  const sessionFile = join(directory, "session.jsonl");
  const entries = [
    { type: "session", id: "root", parentId: null },
    {
      type: "message",
      id: "user-1",
      parentId: "root",
      timestamp: "2026-11-07T11:30:00.000Z",
      message: { role: "user", content: "make a plan" },
    },
    {
      type: "message",
      id: "todo-1",
      parentId: "user-1",
      timestamp: "2026-11-07T11:31:00.000Z",
      message: {
        role: "toolResult",
        toolName: "todo",
        toolCallId: "call-1",
        content: [{ type: "text", text: "one task" }],
        details: {
          phases: [{ name: "Tasks", tasks: [{ content: "Check history", status: "pending" }] }],
        },
      },
    },
    {
      type: "message",
      id: "answer-1",
      parentId: "todo-1",
      timestamp: "2026-11-07T11:32:16.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "Plan ready." }] },
    },
  ];
  await writeFile(sessionFile, entries.map((entry) => JSON.stringify(entry)).join("\n"));
  const runtime = new FakeOmp();
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
  const handle: AgentPersistenceHandle = {
    provider: "omp",
    sessionId: "history-1",
    nativeHandle: sessionFile,
    metadata: { cwd: directory },
  };

  const session = await client.resumeSession(handle, undefined, undefined, { purpose: "history" });
  const events = [];
  try {
    for await (const event of session.streamHistory()) events.push(event);
  } finally {
    await session.close();
  }

  expect(runtime.recordedLaunches).toHaveLength(0);
  expect(events).toContainEqual({
    type: "timeline",
    provider: "omp",
    item: {
      type: "todo",
      items: [{ text: "Check history", status: "pending", completed: false }],
    },
    timestamp: "2026-11-07T11:32:16.000Z",
  });
});

const text = oneof(
  constantFrom("ok", "Đã xong", "🏁 done", "a\n\nb", "?"),
  // Blank text has no row.
  string({ minLength: 1 }).filter((value) => value.trim() !== ""),
);
const message = oneof(
  text.map((content) => ({ role: "user", content })),
  text.map((value) => ({ role: "assistant", content: [{ type: "text", text: value }] })),
  text.map((thinking) => ({ role: "assistant", content: [{ type: "thinking", thinking }] })),
  // OMP writes this one as an entry of its own, not as a message.
  text.map((content) => ({ role: "compaction", content })),
  // Shown as a tool row.
  text.map((content) => ({ role: "custom", customType: "note", display: true, content })),
  array(
    text.map((content) => ({ content, status: "pending" })),
    { minLength: 1, maxLength: 4 },
  ).map((tasks) => ({
    role: "toolResult",
    toolName: "todo",
    toolCallId: "todo-call",
    content: [{ type: "text", text: "saved" }],
    details: { phases: [{ name: "Tasks", tasks }] },
  })),
);
// Every chat opens with a prompt. A gap is how long after the entry before it one was written.
const chat = record({
  prompt: text,
  startedAt: integer({ min: Date.UTC(2025, 0), max: Date.UTC(2026, 0) }),
  later: array(record({ message, gapMs: integer({ min: 0, max: 86_400_000 }) }), { maxLength: 12 }),
}).map(({ prompt, startedAt, later }) => {
  let time = startedAt;
  return [{ message: { role: "user", content: prompt }, gapMs: 0 }, ...later].map(
    (entry, index) => {
      time += entry.gapMs;
      return {
        type: entry.message.role === "compaction" ? "compaction" : "message",
        id: `entry-${index}`,
        parentId: index === 0 ? null : `entry-${index - 1}`,
        timestamp: new Date(time).toISOString(),
        message: entry.message,
      };
    },
  );
});

async function replayedRows(directory: string, entries: unknown[]) {
  const sessionFile = join(directory, "session.jsonl");
  await writeFile(sessionFile, entries.map((entry) => JSON.stringify(entry)).join("\n"));
  const client = new OmpAgentClient({ logger: createTestLogger(), runtime: new FakeOmp() });
  const session = await client.resumeSession(
    {
      provider: "omp",
      sessionId: "history-times",
      nativeHandle: sessionFile,
      metadata: { cwd: directory },
    },
    undefined,
    undefined,
    { purpose: "history" },
  );
  const rows: Array<Extract<AgentStreamEvent, { type: "timeline" }>> = [];
  for await (const event of session.streamHistory()) {
    if (event.type === "timeline") rows.push(event);
  }
  await session.close();
  return rows.map((row) => [row.item.type, row.timestamp]);
}

test("rule: every row of an old chat, its to-do list too, keeps the time it happened", async () => {
  const directory = await createTempDir("paseo-omp-history-times-");
  await assertProperty(
    asyncProperty(chat, async (entries) => {
      const spoken = entries.filter((entry) => entry.message.role !== "toolResult");
      const rowOf: Record<string, string> = {
        user: "user_message",
        assistant: "assistant_message",
        custom: "tool_call",
        compaction: "compaction",
      };
      const expected = spoken.map(({ message: { role, content }, timestamp }) => {
        const thinks = Array.isArray(content) && content[0].type === "thinking";
        return [thinks ? "reasoning" : rowOf[role], timestamp];
      });
      // A todo result has no row where it happened; the list stands once, after the last row.
      if (spoken.length < entries.length) expected.push(["todo", spoken.at(-1)!.timestamp]);
      expect(await replayedRows(directory, entries)).toEqual(expected);
    }),
  );
});
