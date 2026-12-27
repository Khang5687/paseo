import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  oneof,
  option,
  property,
  record as shape,
  string,
} from "fast-check";
import { expect, it } from "vitest";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import { applyStreamEvent, type StreamItem } from "@/types/stream";
import { readTurnFailure } from "@/types/turn-failure";
import { chatShowsRefusal, findRetryMessage, sendFromQueue } from "./retry";

type TimelineItem = Extract<AgentStreamEventPayload, { type: "timeline" }>["item"];

class Chat {
  tail: StreamItem[] = [];
  head: StreamItem[] = [];
  private seq = 0;

  receive(event: AgentStreamEventPayload) {
    this.seq += 1;
    const next = applyStreamEvent({
      tail: this.tail,
      head: this.head,
      event,
      timestamp: new Date(this.seq),
      timelineCursor: { epoch: "epoch", seq: this.seq, anchorSeq: this.seq },
    });
    this.tail = next.tail;
    this.head = next.head;
  }

  item(item: TimelineItem) {
    this.receive({ type: "timeline", provider: "claude", item });
  }

  /** The host writes the reason of a failed turn into the chat as agent text. */
  failTurn(reason: string, details: string | null) {
    const text = details ? `${reason}\n\n${details}` : reason;
    this.item({ type: "assistant_message", text: `[System Error] ${text}` });
    this.receive({ type: "turn_failed", provider: "claude", error: reason });
  }

  rows() {
    return [...this.tail, ...this.head].filter((item) => item.kind === "assistant_message");
  }

  failures() {
    return this.rows().flatMap((item) => {
      const failure = readTurnFailure(item.text);
      return failure ? [{ id: item.id, ...failure }] : [];
    });
  }

  retryText(failureId: string) {
    return findRetryMessage({ tail: this.tail, head: this.head, failureId })?.text ?? null;
  }
}

const words = oneof(
  constantFrom(
    "You've hit your usage limit",
    "Requested mock provider failure",
    "Hết hạn mức, thử lại sau 🚫",
    "spawn claude ENOENT",
    "Half an answ",
    "The log says [System Error] twice.",
  ),
  string({ minLength: 1, maxLength: 30 })
    .map((text) => text.replace(/\s+/g, " ").trim())
    // An empty reason never reaches the chat: the host writes a default one.
    .filter((text) => text.length > 0 && !text.startsWith("[System Error]")),
);
const turns = array(
  shape({
    prompt: words,
    // The replies the agent wrote before the turn ended. Some providers send no message id.
    replies: array(shape({ text: words, hasId: boolean() }), { maxLength: 3 }),
    failure: option(shape({ reason: words, details: option(words) })),
  }),
  { minLength: 1, maxLength: 5 },
);

it("rule: a failed turn says why on a line of its own, apart from what the agent wrote", () => {
  assertProperty(
    property(turns, (played) => {
      const chat = new Chat();
      for (const [index, turn] of played.entries()) {
        chat.item({ type: "user_message", text: turn.prompt, messageId: `prompt-${index}` });
        for (const [part, reply] of turn.replies.entries()) {
          chat.item({
            type: "assistant_message",
            text: reply.text,
            ...(reply.hasId ? { messageId: `reply-${index}-${part}` } : {}),
          });
        }
        if (turn.failure) chat.failTurn(turn.failure.reason, turn.failure.details);
        else chat.receive({ type: "turn_completed", provider: "claude" });
      }

      const failed = played.flatMap((turn) => (turn.failure ? [turn.failure] : []));
      expect(chat.failures().map(({ reason, details }) => ({ reason, details }))).toEqual(failed);

      const written = chat
        .rows()
        .filter((item) => !readTurnFailure(item.text))
        .map((item) => item.text)
        .join("");
      const sent = played
        .flatMap((turn) => turn.replies)
        .map((reply) => reply.text)
        .join("");
      expect(written).toBe(sent);

      // Only the turn the chat ends with can be tried again, with the message it answered.
      const last = played.at(-1)!;
      expect(
        chat
          .failures()
          .map(({ id }) => chat.retryText(id))
          .filter((text) => text !== null),
      ).toEqual(last.failure ? [last.prompt] : []);
    }),
  );
});

it("splits the provider's reason from its error code and diagnostic", () => {
  expect(readTurnFailure("[System Error] Login expired\n\ncode: 401\n\nRun claude login")).toEqual({
    reason: "Login expired",
    details: "code: 401\n\nRun claude login",
  });
  expect(readTurnFailure("The host writes `[System Error]` first.")).toBeNull();
});

it("offers no retry for a turn another agent started", () => {
  const chat = new Chat();
  chat.item({ type: "user_message", text: "mine", messageId: "mine" });
  chat.item({ type: "assistant_message", text: "done", messageId: "done" });
  const [answered] = chat.rows();
  chat.failTurn("Login expired", null);
  const failure = chat.failures()[0]!;
  const fromAgent: StreamItem = {
    kind: "tool_call",
    id: "agent-message",
    timestamp: new Date(0),
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: "agent-message",
        name: "agent_message",
        status: "completed",
        error: null,
        detail: { type: "unknown", input: null, output: null },
        agentMessage: {
          event: "message",
          sender: { id: "other", title: "Other agent" },
          text: "Check the build",
        },
      },
    },
  };
  const failed = chat.rows().find((item) => item.id === failure.id)!;
  expect(
    findRetryMessage({ tail: [answered!, fromAgent, failed], head: [], failureId: failure.id }),
  ).toBeNull();
});

it("offers no retry for a message its sender got back", () => {
  const chat = new Chat();
  chat.item({ type: "user_message", text: "mine", messageId: "mine", returned: true });
  chat.failTurn("You've hit your usage limit", null);
  expect(chat.retryText(chat.failures()[0]!.id)).toBeNull();
});

it("knows a refused message the chat gives the reason of", () => {
  const chat = new Chat();
  const shows = (messageId: string) =>
    chatShowsRefusal({ tail: chat.tail, head: chat.head, messageId });
  const limit = "You've hit your usage limit";

  // A turn that started and failed did not give the message back.
  chat.item({ type: "user_message", text: "taken", messageId: "taken" });
  chat.failTurn(limit, null);
  expect(shows("taken")).toBe(false);

  chat.item({ type: "user_message", text: "mine", messageId: "mine", returned: true });
  expect(shows("mine")).toBe(false);
  chat.failTurn(limit, "code: 429");
  expect(shows("mine")).toBe(true);
  // The next one failed before it reached the chat, with the same words or not.
  expect(shows("not in the chat")).toBe(false);

  // It stays in the chat when others write below it.
  chat.item({ type: "user_message", text: "next", messageId: "next" });
  chat.item({ type: "assistant_message", text: "Done." });
  expect(shows("mine")).toBe(true);
});

it("tries a message that still waits in the queue again from there, never as a copy", async () => {
  const results = [
    { promoted: true } as const,
    { promoted: false, reason: "already_dispatching" } as const,
    { promoted: false, reason: "not_found" } as const,
  ];
  const promoted: string[] = [];
  const client = {
    promoteAgentQueueItem: async (_agentId: string, messageId: string) => {
      promoted.push(messageId);
      return results[promoted.length - 1]!;
    },
  };
  const wasQueued: boolean[] = [];
  for (const clientMessageId of ["waiting", "leaving", "sent", undefined]) {
    wasQueued.push(await sendFromQueue(client, "agent", { clientMessageId }));
  }
  expect(wasQueued).toEqual([true, true, false, false]);
  expect(promoted).toEqual(["waiting", "leaving", "sent"]);
});
