import type { SideTopic } from "@getpaseo/protocol/side-topics/schemas";

export type { SideTopic };
export type SideTopicEntry = SideTopic["entries"][number];

export type SideTopicChange =
  | { kind: "upsert"; topic: SideTopic }
  | { kind: "remove"; topicId: string };

/** Applies one daemon change; an older copy of a topic never replaces a newer one. */
export function applySideTopicChange(topics: SideTopic[], change: SideTopicChange): SideTopic[] {
  if (change.kind === "remove") {
    return topics.some((topic) => topic.id === change.topicId)
      ? topics.filter((topic) => topic.id !== change.topicId)
      : topics;
  }
  const index = topics.findIndex((topic) => topic.id === change.topic.id);
  if (index === -1) return [...topics, change.topic];
  if (topics[index]!.updatedAt > change.topic.updatedAt) return topics;
  const next = topics.slice();
  next[index] = change.topic;
  return next;
}

/** One chat's topics, oldest first, the order of the panel's tabs. A moved topic stays until ✕. */
export function topicsForAgent(topics: readonly SideTopic[], agentId: string): SideTopic[] {
  return topics
    .filter((topic) => topic.agentId === agentId)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export interface SideTopicsChip {
  count: number;
  /** A topic has an answer the owner has not opened yet. */
  hasNew: boolean;
  /** A copy is still answering. */
  answering: boolean;
}

export function sideTopicsChip(topics: readonly SideTopic[]): SideTopicsChip {
  return {
    count: topics.length,
    hasNew: topics.some((topic) => topic.unread),
    answering: topics.some((topic) => topic.answering),
  };
}

/** The meta line's second half: how old the copy is, in the chat's own turns. */
export type SideTopicAge =
  | { kind: "none" }
  | { kind: "asleep" }
  | { kind: "fresh"; questions: number }
  | { kind: "behind"; turns: number };

export function sideTopicAge(topic: SideTopic): SideTopicAge {
  if (topic.copy === "asleep")
    return topic.entries.length === 0 ? { kind: "none" } : { kind: "asleep" };
  if (topic.sourceTurnsSince > 0) return { kind: "behind", turns: topic.sourceTurnsSince };
  return {
    kind: "fresh",
    questions: topic.entries.filter((entry) => entry.kind === "question").length,
  };
}
