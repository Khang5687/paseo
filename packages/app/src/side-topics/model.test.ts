import {
  array,
  assert as assertProperty,
  constantFrom,
  nat,
  oneof,
  constant,
  property,
  record,
} from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applySideTopicChange,
  sideTopicAge,
  sideTopicsChip,
  topicsForAgent,
  type SideTopic,
} from "./model";

function topic(overrides: Partial<SideTopic> & { id: string }): SideTopic {
  return {
    agentId: "chat-1",
    title: "Why so slow",
    status: "open",
    copy: "live",
    answering: false,
    copyMadeAt: "2026-12-11T10:00:00.000Z",
    sourceTurnsSince: 0,
    unread: false,
    movedToAgentId: null,
    entries: [],
    createdAt: "2026-12-11T10:00:00.000Z",
    updatedAt: "2026-12-11T10:00:00.000Z",
    ...overrides,
  };
}

const entry = constantFrom(
  { id: "e1", kind: "question", text: "q", at: "" } as const,
  { id: "e2", kind: "answer", text: "a", at: "" } as const,
);

it("rule: a topic that is answering never says its copy is asleep", () => {
  assertProperty(
    property(
      record({
        copy: constantFrom("asleep" as const, "live" as const),
        entries: array(entry, { maxLength: 5 }),
        sourceTurnsSince: nat(9),
        copyMadeAt: oneof(constant(null), constant("2026-12-11T10:00:00.000Z")),
      }),
      (fields) => {
        const answering = topic({ id: "a", answering: true, ...fields });
        expect(sideTopicAge(answering).kind).not.toBe("asleep");
      },
    ),
  );
});

describe("applySideTopicChange", () => {
  it("never lets an older copy of a topic replace a newer one", () => {
    const newer = topic({ id: "t1", updatedAt: "2026-12-11T10:05:00.000Z", unread: true });
    const older = topic({ id: "t1", updatedAt: "2026-12-11T10:01:00.000Z" });

    expect(applySideTopicChange([newer], { kind: "upsert", topic: older })).toEqual([newer]);
    expect(applySideTopicChange([older], { kind: "upsert", topic: newer })).toEqual([newer]);
    expect(applySideTopicChange([newer], { kind: "remove", topicId: "t1" })).toEqual([]);
  });
});

describe("topicsForAgent", () => {
  it("lists one chat's topics oldest first, moved ones included", () => {
    const topics = [
      topic({ id: "b", createdAt: "2026-12-11T10:02:00.000Z", status: "moved" }),
      topic({ id: "other", agentId: "chat-2" }),
      topic({ id: "a", createdAt: "2026-12-11T10:01:00.000Z" }),
    ];

    expect(topicsForAgent(topics, "chat-1", new Set()).map((t) => t.id)).toEqual(["a", "b"]);
    expect(topicsForAgent(topics, "chat-1", new Set(["a"])).map((t) => t.id)).toEqual(["b"]);
  });
});

describe("sideTopicsChip", () => {
  it("counts topics and shows the dot only while an answer is unread", () => {
    expect(sideTopicsChip([topic({ id: "a" }), topic({ id: "b", unread: true })])).toEqual({
      count: 2,
      hasNew: true,
      answering: false,
    });
    expect(sideTopicsChip([topic({ id: "a", answering: true })]).hasNew).toBe(false);
  });
});

describe("sideTopicAge", () => {
  it("warns once the chat has moved on since the copy was made", () => {
    const entries = [
      { id: "e1", kind: "question" as const, text: "q", at: "2026-12-11T10:00:00.000Z" },
    ];
    expect(sideTopicAge(topic({ id: "a", entries }))).toEqual({ kind: "fresh", questions: 1 });
    expect(sideTopicAge(topic({ id: "a", entries, sourceTurnsSince: 3 }))).toEqual({
      kind: "behind",
      turns: 3,
    });
    expect(sideTopicAge(topic({ id: "a", entries, copy: "asleep", sourceTurnsSince: 3 }))).toEqual({
      kind: "asleep",
    });
  });
});
