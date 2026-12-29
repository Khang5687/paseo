import { describe, expect, test } from "vitest";

import type { AgentTimelineItem } from "../../agent-sdk-types.js";
import { streamOmpCoreHistory } from "./message-history.js";
import { OmpRuntimeEventSchema, type OmpAgentMessage } from "./rpc-types.js";
import { OmpSubagentIndex } from "./subagent-index.js";
import { OmpHarness } from "./test-utils/omp-harness.js";

interface Block {
  type: "thinking" | "text";
  text: string;
  narration?: boolean;
}

const THOUGHT: Block = { type: "thinking", text: "Two bugs left, stability first." };
const UPDATE: Block = {
  type: "thinking",
  text: "The median is right now. Next I fix merge.\n\n",
  narration: true,
};
const ASK = {
  type: "toolCall",
  id: "ask-1",
  name: "ask",
  arguments: {
    questions: [{ id: "go", question: "Go on?", options: [{ label: "Yes" }, { label: "No" }] }],
  },
};

class StreamedReply {
  constructor(
    private readonly omp: OmpHarness,
    private readonly options: { api: string; updates: "delta" | "full"; id: string },
  ) {
    this.emit({ type: "message_start", message: this.message([]) });
  }

  emit(event: Record<string, unknown>): void {
    this.omp.emit(OmpRuntimeEventSchema.parse(event));
  }

  message(content: unknown[]): Record<string, unknown> {
    return { role: "assistant", api: this.options.api, responseId: this.options.id, content };
  }

  delta(kind: Block["type"], contentIndex: number, delta: string): void {
    this.update({ type: `${kind}_delta`, contentIndex, delta });
  }

  /** Sends the block at `index` of `blocks` in pieces of `size` characters. */
  block(blocks: Block[], index: number, size = 18): void {
    const block = blocks[index]!;
    this.update({ type: `${block.type}_start`, contentIndex: index });
    for (let at = 0; at < block.text.length; at += size) {
      this.delta(block.type, index, block.text.slice(at, at + size));
    }
    const parts = blocks.slice(0, index + 1).map(toOmpBlock);
    const { thinking: _text, ...ended } = { thinking: "", ...parts[index]! };
    this.update({
      type: `${block.type}_end`,
      contentIndex: index,
      content: block.text,
      ...(this.options.updates === "delta"
        ? { block: ended }
        : { partial: this.message(structuredClone(parts)) }),
    });
  }

  end(content: unknown[]): void {
    this.emit({ type: "message_end", message: this.message(content) });
  }

  private update(assistantMessageEvent: Record<string, unknown>): void {
    this.emit({
      type: "message_update",
      messageId: "msg-1",
      message: this.options.updates === "delta" ? { role: "assistant" } : this.message([]),
      assistantMessageEvent,
    });
  }
}

function toOmpBlock(block: Block): Record<string, unknown> {
  if (block.type === "text") return { type: "text", text: block.text };
  return {
    type: "thinking",
    thinking: block.text,
    thinkingSignature: "signed",
    ...(block.narration ? { narration: true } : {}),
  };
}

/** Rows as a reader sees them: neighbours of one kind and message are one row. */
function rows(items: AgentTimelineItem[]): Array<{ type: string; text: string }> {
  const joined: Array<{ type: string; text: string; id: string | undefined }> = [];
  for (const item of items) {
    if (item.type !== "assistant_message" && item.type !== "reasoning") {
      joined.push({ type: item.type, text: "", id: undefined });
      continue;
    }
    const id = item.type === "assistant_message" ? item.messageId : undefined;
    const last = joined.at(-1);
    if (last?.type === item.type && last.id === id) last.text += item.text;
    else joined.push({ type: item.type, text: item.text, id });
  }
  return joined.map(({ type, text }) => ({ type, text }));
}

async function startReply(
  options: { api?: string; updates?: "delta" | "full"; id?: string } = {},
): Promise<{ omp: OmpHarness; reply: StreamedReply }> {
  const omp = new OmpHarness();
  await omp.start();
  await omp.requireStartTurn("fix it");
  const reply = new StreamedReply(omp, {
    api: "anthropic-messages",
    updates: "delta",
    id: "reply-1",
    ...options,
  });
  return { omp, reply };
}

async function replay(message: OmpAgentMessage): Promise<AgentTimelineItem[]> {
  const items: AgentTimelineItem[] = [];
  for await (const event of streamOmpCoreHistory("omp", [message], [])) {
    if (event.type === "timeline") items.push(event.item);
  }
  return items;
}

describe("OMP narration in thinking blocks", () => {
  test.each([
    { api: "anthropic-messages", updates: "delta" as const },
    { api: "anthropic-messages", updates: "full" as const },
    { api: "bedrock-converse-stream", updates: "delta" as const },
  ])("shows a marked block as a message ($api, $updates updates)", async (options) => {
    const { omp, reply } = await startReply(options);
    const blocks = [THOUGHT, UPDATE];
    reply.block(blocks, 0);
    reply.block(blocks, 1);
    reply.end(blocks.map(toOmpBlock));
    reply.emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: {} });

    expect(rows(omp.timeline())).toEqual([
      { type: "reasoning", text: THOUGHT.text },
      { type: "assistant_message", text: UPDATE.text },
      { type: "tool_call", text: "" },
    ]);
    expect(omp.eventTypes()).not.toContain("turn_completed");
  });

  test.each([
    { name: "one marked block first", blocks: [UPDATE] },
    {
      name: "two marked blocks",
      blocks: [THOUGHT, UPDATE, { ...UPDATE, text: "Then the tests.\n\n" }],
    },
    { name: "marked block, then text", blocks: [THOUGHT, UPDATE, { type: "text", text: "Done." }] },
    { name: "no mark", blocks: [THOUGHT, { type: "text", text: "Done." }] },
  ] as Array<{ name: string; blocks: Block[] }>)(
    "shows the same rows live and from history: $name",
    async ({ blocks }) => {
      const { omp, reply } = await startReply();
      for (const index of blocks.keys()) reply.block(blocks, index);
      const content = blocks.map(toOmpBlock);
      reply.end(content);
      const live = rows(omp.timeline());

      const message = reply.message(content) as unknown as OmpAgentMessage;
      expect(rows(await replay(message))).toEqual(live);
      const text = (kind: string) =>
        live.flatMap((row) => (row.type === kind ? [row.text] : [])).join("");
      const written = (shown: boolean) =>
        blocks
          .filter((block) => (block.type === "text" || block.narration === true) === shown)
          .map((block) => block.text)
          .join("");
      expect(text("assistant_message")).toBe(written(true));
      expect(text("reasoning")).toBe(written(false));
    },
  );

  test("shows the message before the question that follows it", async () => {
    const { omp, reply } = await startReply();
    const blocks = [THOUGHT, UPDATE];
    reply.block(blocks, 0);
    reply.block(blocks, 1);

    expect(rows(omp.timeline()).at(-1)).toEqual({ type: "assistant_message", text: UPDATE.text });
    expect(omp.pendingPermissions()).toHaveLength(0);

    reply.end([...blocks.map(toOmpBlock), ASK]);
    omp.emit({
      type: "extension_ui_request",
      id: "select-1",
      method: "select",
      title: "Go on?",
      options: ["Yes", "No", "Other (type your own)"],
    });
    expect(omp.pendingPermissions()).toHaveLength(1);
    expect(rows(omp.timeline())).toEqual([
      { type: "reasoning", text: THOUGHT.text },
      { type: "assistant_message", text: UPDATE.text },
    ]);
  });

  test("streams a long thought before it ends", async () => {
    const { omp, reply } = await startReply();
    const start = "a".repeat(1000);
    reply.delta("thinking", 0, start);
    expect(omp.timeline()).toEqual([]);
    reply.delta("thinking", 0, "b");
    reply.delta("thinking", 0, "c");
    expect(rows(omp.timeline())).toEqual([{ type: "reasoning", text: `${start}bc` }]);
  });

  test("streams thinking at once for a model that cannot narrate in it", async () => {
    const { omp, reply } = await startReply({ api: "openai-completions" });
    reply.delta("thinking", 0, "plan");
    expect(omp.timeline()).toEqual([{ type: "reasoning", text: "plan" }]);
  });

  test("keeps a thought that was cut off as thinking", async () => {
    const { omp, reply } = await startReply();
    reply.delta("thinking", 0, "half a tho");
    reply.end([{ type: "thinking", thinking: "half a tho" }]);
    expect(omp.timeline()).toEqual([{ type: "reasoning", text: "half a tho" }]);
  });

  test("keeps a half thought when the session closes", async () => {
    const { omp, reply } = await startReply();
    reply.delta("thinking", 0, "half a tho");
    await omp.close();
    expect(omp.timeline()).toEqual([{ type: "reasoning", text: "half a tho" }]);
  });

  test("keeps a half thought of OMP's own run when the user sends a prompt", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.runtime().beginTurn();
    const reply = new StreamedReply(omp, {
      api: "anthropic-messages",
      updates: "delta",
      id: "reply-1",
    });
    reply.delta("thinking", 0, "first half, ");
    await omp.requireStartTurn("and now this");
    reply.delta("thinking", 0, "second half");
    reply.end([{ type: "thinking", thinking: "first half, second half" }]);
    expect(rows(omp.timeline())).toEqual([{ type: "reasoning", text: "first half, second half" }]);
  });

  test("shows a subagent's marked block as its message", async () => {
    const { reply } = await startReply();
    const message = reply.message([THOUGHT, UPDATE].map(toOmpBlock)) as unknown as OmpAgentMessage;
    const events = await new OmpSubagentIndex().handleEvent(
      {},
      {
        id: "child-1",
        event: { type: "message_end", message },
      },
    );
    expect(
      events.map((event) =>
        event.type === "provider_subagent" && event.event.type === "timeline"
          ? event.event.item
          : event,
      ),
    ).toEqual([
      { type: "reasoning", text: THOUGHT.text },
      { type: "assistant_message", text: UPDATE.text, messageId: "reply-1" },
    ]);
  });
});
