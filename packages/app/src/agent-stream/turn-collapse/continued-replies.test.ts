import { describe, expect, it } from "vitest";
import type { PluginTimelineStreamItem, StreamItem, ToolCallItem } from "@/types/stream";
import type { ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { prepareGroupedHistory } from "@/tool-calls/detail-level/grouping";
import { buildOverviewGroup } from "@/tool-calls/detail-level/overview/model";
import { collapseTurns, type CollapseTurnsInput } from "./model";

const at = new Date("2026-01-01T00:00:00.000Z");
const FULL = `## What I found\n\n${"The check is green and the cause is known. ".repeat(20)}`;
const MEDIUM = "Yes, it is safe to merge. The check is green and nothing else is open.";
const SHORT = "Waiting for your answer.";
const LONGER =
  "Both open to-dos need you, so I leave them open. The first is the phone check and the second is the merge, which I do right after it.";

function user(id: string): StreamItem {
  return { kind: "user_message", id, text: id, timestamp: at };
}

function reply(id: string, text: string): StreamItem {
  return { kind: "assistant_message", id, messageId: id, text, timestamp: at };
}

function tool(
  id: string,
  name = "Bash",
  detail: ToolCallDetail = { type: "shell", command: id },
  metadata?: Record<string, unknown>,
): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at,
    payload: {
      source: "agent",
      data: {
        provider: "omp",
        callId: id,
        name,
        status: "completed",
        error: null,
        detail,
        ...(metadata ? { metadata } : {}),
      },
    },
  };
}

function marker(id: string): ToolCallItem {
  return tool(
    id,
    "turn_continued",
    { type: "plain_text", label: "2 open to-dos", icon: "sparkles" },
    { synthetic: true, source: "omp_turn_continued" },
  );
}

function card(sourceId: string, part: string, text: string): PluginTimelineStreamItem {
  return {
    kind: "plugin",
    id: `cards/${sourceId}/${part}`,
    source: reply(sourceId, text),
    timestamp: at,
    pluginId: "cards",
    pluginItemId: `${sourceId}/${part}`,
    itemKind: "card",
    version: 1,
    data: {},
  };
}

function inTurn(turnId: string, items: StreamItem[]): StreamItem[] {
  return items.map((item) => Object.assign({}, item, { turnId }));
}

function collapse(tail: StreamItem[], options: Partial<CollapseTurnsInput> = {}) {
  return collapseTurns({
    tail,
    isLatestTurnOpen: false,
    expandedHostIds: new Set(),
    unfoldedCallIds: new Set(),
    getGroupedCalls: () => undefined,
    previousSummaryRowsByHostId: new Map(),
    ...options,
  });
}

const ids = (items: StreamItem[]) => items.map((item) => item.id);

describe("answers the agent had finished before it went on by itself", () => {
  it.each([
    { name: "a full answer and a short status line", answer: FULL, last: SHORT },
    { name: "a medium answer and a short status line", answer: MEDIUM, last: SHORT },
    { name: "a medium answer and a longer last reply", answer: MEDIUM, last: LONGER },
    { name: "a one-word answer and a full last reply", answer: "Yes.", last: FULL },
  ])("keeps $name", ({ answer, last }) => {
    const result = collapse([
      user("prompt"),
      tool("before"),
      reply("answer", answer),
      marker("mark"),
      reply("last", last),
    ]);
    expect(ids(result.tail)).toEqual(["prompt", "turn-summary:answer", "answer", "last"]);
    expect(result.summaryRowsByHostId.get("answer")).toMatchObject({
      messageCount: 0,
      tools: { commandCount: 1, otherToolCount: 0 },
    });
    // The mark has no row, so a reading position on it moves to the reply after it.
    expect(result.replacementRowIdByHiddenRowId.get("mark")).toBe("last");
  });

  it.each([FULL, MEDIUM])(
    "folds the work after the mark under a second line, without counting the mark",
    (answer) => {
      const items = [
        user("prompt"),
        tool("before"),
        reply("answer", answer),
        marker("mark"),
        reply("narration", "Checking."),
        tool("after"),
        reply("last", SHORT),
      ];
      const result = collapse(items);
      expect(ids(result.tail)).toEqual([
        "prompt",
        "turn-summary:answer",
        "answer",
        "turn-summary:last",
        "last",
      ]);
      expect(result.summaryRowsByHostId.get("last")).toMatchObject({
        messageCount: 1,
        tools: { commandCount: 1, otherToolCount: 0 },
      });

      const opened = collapse(items, { expandedHostIds: new Set(["last"]) });
      expect(ids(opened.tail)).toEqual([
        "prompt",
        "turn-summary:answer",
        "answer",
        "turn-summary:last",
        "mark",
        "narration",
        "after",
        "last",
      ]);
      expect([...opened.nestedItemIds]).toEqual(["mark", "narration", "after"]);
      expect(ids(collapse(items).tail)).toEqual(ids(result.tail));
    },
  );

  it("keeps three replies when the agent went on twice", () => {
    const result = collapse([
      user("prompt"),
      tool("before"),
      reply("first", MEDIUM),
      marker("mark-1"),
      reply("second", SHORT),
      marker("mark-2"),
      reply("third", LONGER),
    ]);
    expect(ids(result.tail)).toEqual(["prompt", "turn-summary:first", "first", "second", "third"]);
  });

  it("still folds words between tool calls", () => {
    const result = collapse([
      user("prompt"),
      reply("narration", MEDIUM),
      tool("one"),
      reply("answer", MEDIUM),
      marker("mark"),
      reply("narration-2", "Looking at the to-dos first."),
      tool("two"),
      reply("last", SHORT),
    ]);
    expect(ids(result.tail)).toEqual([
      "prompt",
      "turn-summary:answer",
      "answer",
      "turn-summary:last",
      "last",
    ]);
  });

  it("keeps every card of an answer a plugin splits", () => {
    const result = collapse([
      user("prompt"),
      tool("before"),
      card("answer", "1", MEDIUM),
      card("answer", "2", MEDIUM),
      marker("mark"),
      tool("after"),
      reply("last", SHORT),
    ]);
    expect(ids(result.tail)).toEqual([
      "prompt",
      "turn-summary:answer",
      "cards/answer/1",
      "cards/answer/2",
      "turn-summary:last",
      "last",
    ]);
  });

  it("keeps the answer when Load earlier brings it after the mark", () => {
    const page = inTurn("t1", [marker("mark"), tool("after"), reply("last", SHORT)]);
    const partial = collapse(page, { hasOlderHistory: true });
    expect(ids(partial.tail)).toEqual(["turn-summary:turn:t1", "last"]);
    expect(partial.tail[0]).toMatchObject({ isPartial: true });

    const earlier = inTurn("t1", [user("prompt"), tool("before"), reply("answer", MEDIUM)]);
    const whole = collapse([...earlier, ...page]);
    expect(ids(whole.tail)).toEqual([
      "prompt",
      "turn-summary:turn:t1:answer",
      "answer",
      "turn-summary:turn:t1",
      "last",
    ]);
  });

  it("shows the turn as it ran while it runs and while the reader keeps it open", () => {
    const items = inTurn("t1", [
      user("prompt"),
      tool("before"),
      reply("answer", MEDIUM),
      marker("mark"),
      reply("last", SHORT),
    ]);
    expect(ids(collapse(items, { isLatestTurnOpen: true }).tail)).toEqual(ids(items));
    const kept = collapse(items, { unfoldedCallIds: new Set(["prompt", "before", "mark"]) });
    expect(ids(kept.tail)).toEqual(ids(items));
  });

  it("does not fold a turn without work", () => {
    const items = [user("prompt"), reply("answer", MEDIUM), marker("mark"), reply("last", SHORT)];
    expect(ids(collapse(items).tail)).toEqual(ids(items));
  });

  it("leaves an unmarked turn to the rule by length", () => {
    const result = collapse([
      user("prompt"),
      tool("before"),
      reply("earlier", MEDIUM),
      tool("after"),
      reply("last", SHORT),
    ]);
    expect(ids(result.tail)).toEqual(["prompt", "turn-summary:last", "last"]);
  });

  it("does not take a tool that only shares the name for a mark", () => {
    const result = collapse([
      user("prompt"),
      reply("earlier", MEDIUM),
      tool("other", "turn_continued"),
      reply("last", SHORT),
    ]);
    expect(ids(result.tail)).toEqual(["prompt", "turn-summary:last", "last"]);
  });

  it("stands outside tool groups, so grouped tool calls do not hide the mark", () => {
    const grouped = prepareGroupedHistory({
      tail: [
        user("prompt"),
        tool("before"),
        reply("answer", MEDIUM),
        marker("mark"),
        tool("after-1"),
        tool("after-2"),
        reply("last", SHORT),
      ],
      buildGroup: buildOverviewGroup,
    });
    expect(ids(grouped.tail)).toEqual(["prompt", "before", "answer", "mark", "after-1", "last"]);
    expect(grouped.groupsByHostId.get("after-1")?.summary).toMatchObject({
      commandCount: 2,
      otherToolCount: 0,
    });
    const result = collapse(grouped.tail, {
      getGroupedCalls: (id) => grouped.groupsByHostId.get(id)?.run.calls,
    });
    expect(ids(result.tail)).toEqual([
      "prompt",
      "turn-summary:answer",
      "answer",
      "turn-summary:last",
      "last",
    ]);
  });
});
