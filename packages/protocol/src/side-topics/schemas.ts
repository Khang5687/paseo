import { z } from "zod";

// "By the way" side topics: side questions the owner asks a forked copy of a chat while the chat
// keeps working. The host saves every topic (see docs/by-the-way.md).

// One line of a topic's talk. `notice` is Paseo's own line (a fresh copy, a copy that went to
// sleep); `error` is a question that got no answer.
export const SideTopicEntrySchema = z.object({
  id: z.string(),
  kind: z.enum(["question", "answer", "notice", "error"]),
  text: z.string(),
  at: z.string(),
});

export const SideTopicSchema = z.object({
  id: z.string(),
  // The chat the topic belongs to.
  agentId: z.string(),
  title: z.string(),
  // `moved`: "Make it a chat" turned the topic into its own chat (`movedToAgentId`).
  status: z.enum(["open", "moved"]),
  // `asleep`: no live copy; the next question makes a fresh one and hands it the earlier talk.
  copy: z.enum(["live", "asleep"]),
  answering: z.boolean(),
  // When the current (or last) copy was made.
  copyMadeAt: z.string().nullable(),
  // Turns the chat finished after the copy was made.
  sourceTurnsSince: z.number().int().nonnegative(),
  // An answer nobody has looked at yet, on any device.
  unread: z.boolean(),
  movedToAgentId: z.string().nullable(),
  entries: z.array(SideTopicEntrySchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const SideTopicsListRequestSchema = z.object({
  type: z.literal("side_topics.list.request"),
  requestId: z.string(),
  subscribe: z.object({ subscriptionId: z.string().optional() }).optional(),
});

// Omit `topicId` to start a new topic. The response comes once the question is saved; the
// answer arrives as a `side_topics.changed` update.
export const SideTopicsAskRequestSchema = z.object({
  type: z.literal("side_topics.ask.request"),
  requestId: z.string(),
  agentId: z.string(),
  topicId: z.string().optional(),
  question: z.string(),
});

// The ✕ on a tab: the topic and its copy are gone.
export const SideTopicsCloseRequestSchema = z.object({
  type: z.literal("side_topics.close.request"),
  requestId: z.string(),
  topicId: z.string(),
});

export const SideTopicsSeenRequestSchema = z.object({
  type: z.literal("side_topics.seen.request"),
  requestId: z.string(),
  topicId: z.string(),
});

// "Make it a chat": a new chat in the same project with the agent's memory plus the side talk.
export const SideTopicsMakeChatRequestSchema = z.object({
  type: z.literal("side_topics.make_chat.request"),
  requestId: z.string(),
  topicId: z.string(),
});

// "Send to chat": a short summary for the owner to edit in the chat's message box.
export const SideTopicsSummaryRequestSchema = z.object({
  type: z.literal("side_topics.summary.request"),
  requestId: z.string(),
  topicId: z.string(),
});

export const SideTopicsListResponseSchema = z.object({
  type: z.literal("side_topics.list.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().optional(),
    topics: z.array(SideTopicSchema),
    error: z.string().nullable(),
  }),
});

// Live changes for a `side_topics.list.request` subscription.
export const SideTopicsChangedMessageSchema = z.object({
  type: z.literal("side_topics.changed"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      topic: SideTopicSchema,
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      topicId: z.string(),
    }),
  ]),
});

const SideTopicMutationPayloadSchema = z.object({
  requestId: z.string(),
  topic: SideTopicSchema.nullable(),
  error: z.string().nullable(),
});

export const SideTopicsAskResponseSchema = z.object({
  type: z.literal("side_topics.ask.response"),
  payload: SideTopicMutationPayloadSchema,
});

export const SideTopicsSeenResponseSchema = z.object({
  type: z.literal("side_topics.seen.response"),
  payload: SideTopicMutationPayloadSchema,
});

export const SideTopicsCloseResponseSchema = z.object({
  type: z.literal("side_topics.close.response"),
  payload: z.object({
    requestId: z.string(),
    topicId: z.string(),
    error: z.string().nullable(),
  }),
});

export const SideTopicsMakeChatResponseSchema = z.object({
  type: z.literal("side_topics.make_chat.response"),
  payload: z.object({
    requestId: z.string(),
    topic: SideTopicSchema.nullable(),
    // The new chat.
    agentId: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

export const SideTopicsSummaryResponseSchema = z.object({
  type: z.literal("side_topics.summary.response"),
  payload: z.object({
    requestId: z.string(),
    topicId: z.string(),
    summary: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

export type SideTopic = z.infer<typeof SideTopicSchema>;
export type SideTopicEntry = z.infer<typeof SideTopicEntrySchema>;
