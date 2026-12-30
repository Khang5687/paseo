import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { assert as assertProperty, asyncProperty, integer, nat } from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentQueueModel } from "@/agent-queue/model";
import {
  queuedItem,
  startAgentQueueDaemon,
  type AgentQueueDaemon,
} from "@/test/agent-queue-daemon";
import { wrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import type { UserComposerAttachment } from "@/attachments/types";
import { splitComposerAttachmentsForSubmit } from "@/composer/attachments/submit";
import {
  cancelQueuedMessage,
  editQueuedMessage,
  returnToPlaceInQueue,
  sendQueuedMessageNow,
} from "./actions";

const upload = {
  type: "uploaded_file" as const,
  id: "upload-1",
  fileName: "photo.png",
  mimeType: "image/png",
  size: 1,
  path: "/tmp/photo.png",
  role: "image" as const,
};

const queued: PaseoAgentQueueItem = {
  id: "a",
  seq: 1,
  enqueuedAt: "2026-11-30T00:00:00.000Z",
  text: "look at this",
  attachments: [upload],
  sender: { kind: "user" },
  held: false,
  state: "queued",
};

const daemons: AgentQueueDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.close()));
});

/** A real queue model over a host that already holds one message. */
async function queueHolding(
  message: PaseoAgentQueueItem,
  options: { refuse?: "already_dispatching" } = {},
) {
  const daemon = await startAgentQueueDaemon();
  daemons.push(daemon);
  await daemon.publish("agent", { held: false, items: [message] });
  if (options.refuse) daemon.refuseWithdrawals(options.refuse);
  const model = createAgentQueueModel({ serverId: "host", agentId: "agent", host: daemon.host });
  model.subscribe(() => {});
  await daemon.settle();

  const restored: Array<{
    text: string;
    spoken: boolean;
    attachments: UserComposerAttachment[];
  }> = [];
  let alreadySending = 0;
  return {
    model,
    promoted: () =>
      daemon.commands().map((command) => `${command.messageId}:${command.activeTurnBehavior}`),
    restored,
    alreadySendingCount: () => alreadySending,
    commands: () => daemon.commands(),
    composer: {
      restore: (value: (typeof restored)[number]) => restored.push(value),
      alreadySending: () => {
        alreadySending += 1;
      },
    },
  };
}

/**
 * He edits the message at `edited` of a queue of `count`. While he types, the host sends the first
 * `sent` of the others and `added` more arrive. Then he queues it again, which puts it last.
 */
async function queueAfterEdit(input: {
  count: number;
  edited: number;
  sent: number;
  added: number;
}): Promise<string[]> {
  const daemon = await startAgentQueueDaemon();
  try {
    const items = Array.from({ length: input.count }, (_, index) => queuedItem(`m${index}`));
    const publish = (messages: PaseoAgentQueueItem[]) =>
      daemon.publish("agent", {
        held: false,
        items: messages.map((item, index) => Object.assign({}, item, { seq: index + 1 })),
      });
    await publish(items);
    const model = createAgentQueueModel({ serverId: "host", agentId: "agent", host: daemon.host });
    model.subscribe(() => {});
    await daemon.settle();
    let ahead: readonly string[] = [];
    await editQueuedMessage({
      model,
      messageId: `m${input.edited}`,
      restore: (message) => {
        ahead = message.ahead;
      },
      alreadySending: () => {},
    });
    const others = items.filter((_, index) => index !== input.edited).slice(input.sent);
    const added = Array.from({ length: input.added }, (_, index) => queuedItem(`new${index}`));
    await publish([...others, ...added, queuedItem("again")]);
    await daemon.settle();
    await returnToPlaceInQueue({
      client: daemon.client,
      agentId: "agent",
      messageId: "again",
      ahead,
    });
    await daemon.settle();
    return model.getSnapshot().items.map((item) => item.id);
  } finally {
    await daemon.close();
  }
}

it("rule: a queued message he edits keeps its place in line", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 1, max: 6 }),
      nat(5),
      nat(3),
      nat(2),
      async (count, pick, sent, added) => {
        const edited = pick % count;
        const order = await queueAfterEdit({ count, edited, sent, added });
        const before = Array.from({ length: edited }, (_, index) => `m${index}`).slice(sent);
        const after = Array.from(
          { length: count - edited - 1 },
          (_, index) => `m${edited + 1 + index}`,
        );
        const left = after.slice(Math.max(0, sent - edited));
        const arrived = Array.from({ length: added }, (_, index) => `new${index}`);
        expect(order).toEqual([...before, "again", ...left, ...arrived]);
      },
    ),
  );
});

it("puts the first of three messages back in front after an edit", async () => {
  expect(await queueAfterEdit({ count: 3, edited: 0, sent: 0, added: 0 })).toEqual([
    "again",
    "m1",
    "m2",
  ]);
});

describe("editQueuedMessage", () => {
  it("puts the withdrawn text and attachments back in the composer", async () => {
    const queue = await queueHolding(queued);

    await editQueuedMessage({ model: queue.model, messageId: "a", ...queue.composer });

    expect(queue.restored).toEqual([
      {
        text: "look at this",
        spoken: false,
        attachments: [{ kind: "agent_attachment", attachment: upload }],
        providerSwitch: null,
        ahead: [],
      },
    ]);
    expect(queue.alreadySendingCount()).toBe(0);
    expect(queue.model.getSnapshot().items).toEqual([]);
  });

  it("asks the host to put its run results back as chips; cancel does not", async () => {
    const edited = await queueHolding(queued);
    await editQueuedMessage({ model: edited.model, messageId: "a", ...edited.composer });
    expect(edited.commands()).toMatchObject([{ restoreRunResults: true }]);

    const cancelled = await queueHolding(queued);
    await cancelQueuedMessage({ model: cancelled.model, messageId: "a", ...cancelled.composer });
    expect(cancelled.commands()[0]).not.toHaveProperty("restoreRunResults");
  });

  // Files reach the host ahead of images, so the queued order is not the numbered one.
  it.each([
    ["[Image #1] next to [File #2] and [Image #3]", ["Image #1", "File #2", "Image #3"]],
    ["[File #1] then [Image #2] then [Image #3]", ["File #1", "Image #2", "Image #3"]],
    ["the first two lost their token, [Image #3]", ["Image #1", "File #2", "Image #3"]],
    ["only [File #3] kept its token", ["Image #1", "Image #2", "File #3"]],
  ])("keeps naming its pictures and files: %s", async (text, labels) => {
    const report = {
      type: "uploaded_file" as const,
      id: "report",
      fileName: "report.pdf",
      mimeType: "application/pdf",
      size: 1,
      path: "/tmp/report.pdf",
    };
    const second = { ...upload, id: "upload-2" };
    const queue = await queueHolding({ ...queued, text, attachments: [report, upload, second] });

    await editQueuedMessage({ model: queue.model, messageId: "a", ...queue.composer });

    // Sent again as it is, every number still names the same upload.
    const again = splitComposerAttachmentsForSubmit(queue.restored[0]!.attachments);
    const byLabel = again.attachmentRefs.map(({ label, attachmentIndex }) => {
      const attachment = again.attachments[attachmentIndex!]!;
      return [label, "id" in attachment ? attachment.id : null];
    });
    const images = [upload.id, second.id];
    expect(byLabel).toEqual(
      labels.map((label) => [label, label.startsWith("File") ? report.id : images.shift()]),
    );
  });

  it("gives back a dictated message as its words, still marked as spoken", async () => {
    const queue = await queueHolding({
      ...queued,
      text: wrapSpokenInput("look at this", "dictation"),
    });

    await editQueuedMessage({ model: queue.model, messageId: "a", ...queue.composer });

    expect(queue.restored).toMatchObject([{ text: "look at this", spoken: true }]);
  });

  it("gives back the provider switch the message was queued with", async () => {
    const queue = await queueHolding({
      ...queued,
      providerSwitch: { provider: "codex", model: "gpt-5.4" },
    });

    await editQueuedMessage({ model: queue.model, messageId: "a", ...queue.composer });

    expect(queue.restored).toMatchObject([
      {
        providerSwitch: {
          provider: "codex",
          model: "gpt-5.4",
          modeId: null,
          thinkingOptionId: null,
          providerOptions: {},
        },
      },
    ]);
  });

  it("leaves the composer alone when the message already started sending", async () => {
    const queue = await queueHolding(queued, { refuse: "already_dispatching" });

    await editQueuedMessage({ model: queue.model, messageId: "a", ...queue.composer });

    expect(queue.restored).toEqual([]);
    expect(queue.alreadySendingCount()).toBe(1);
  });
});

describe("cancelQueuedMessage", () => {
  it("withdraws the message without touching the composer", async () => {
    const queue = await queueHolding(queued);

    await cancelQueuedMessage({ model: queue.model, messageId: "a", ...queue.composer });

    expect(queue.model.getSnapshot().items).toEqual([]);
    expect(queue.restored).toEqual([]);
    expect(queue.alreadySendingCount()).toBe(0);
  });

  it("says so when the message already started sending", async () => {
    const queue = await queueHolding(queued, { refuse: "already_dispatching" });

    await cancelQueuedMessage({ model: queue.model, messageId: "a", ...queue.composer });

    expect(queue.alreadySendingCount()).toBe(1);
  });
});

describe("sendQueuedMessageNow", () => {
  it.each([
    ["steer", "a:steer"],
    ["interrupt", "a:interrupt"],
    ["queue", "a:steer"],
  ] as const)("with the %s send behavior promotes as %s", async (sendBehavior, expected) => {
    const queue = await queueHolding(queued);

    await sendQueuedMessageNow({ model: queue.model, messageId: "a", sendBehavior });

    expect(queue.promoted()).toEqual([expected]);
  });

  it("notifies onMessageSent once when the promoted row lands in the live stream", async () => {
    const daemon = await startAgentQueueDaemon();
    daemons.push(daemon);
    await daemon.publish("agent", { held: true, items: [{ ...queued, held: true }] });
    daemon.setPromoteDispatchedIds(["a"]);
    const model = createAgentQueueModel({ serverId: "host", agentId: "agent", host: daemon.host });
    model.subscribe(() => {});
    await daemon.settle();

    let triggerDelivered: (() => void) | null = null;
    let unsubscribed = false;
    let sentCalls = 0;

    daemon.holdCommands();
    const pending = sendQueuedMessageNow({
      model,
      messageId: "a",
      sendBehavior: "queue",
      subscribeDelivered: (onDelivered) => {
        triggerDelivered = onDelivered;
        return () => {
          unsubscribed = true;
        };
      },
      onMessageSent: () => {
        sentCalls += 1;
      },
    });

    // Does not scroll early on click; scrolls on the exact commit the prompt lands.
    expect(sentCalls).toBe(0);
    triggerDelivered!();
    expect(sentCalls).toBe(1);

    daemon.releaseCommands();
    await pending;
    expect(sentCalls).toBe(1);
    expect(unsubscribed).toBe(true);
  });

  it("does not notify onMessageSent when promotion is refused or stopped before admission (empty dispatchedIds)", async () => {
    const daemon = await startAgentQueueDaemon();
    daemons.push(daemon);
    await daemon.publish("agent", { held: true, items: [{ ...queued, held: true }] });
    const model = createAgentQueueModel({ serverId: "host", agentId: "agent", host: daemon.host });
    model.subscribe(() => {});
    await daemon.settle();

    let sentCalls = 0;
    daemon.setPromoteDispatchedIds([]);
    await sendQueuedMessageNow({
      model,
      messageId: "a",
      sendBehavior: "steer",
      onMessageSent: () => {
        sentCalls += 1;
      },
    });
    expect(sentCalls).toBe(0);
    expect(model.getSnapshot().held).toBe(true);
    expect(model.getSnapshot().items.map((item) => item.id)).toEqual(["a"]);

    daemon.setPromoteDispatchedIds(null);
    daemon.refusePromotions("already_dispatching");
    await sendQueuedMessageNow({
      model,
      messageId: "a",
      sendBehavior: "steer",
      onMessageSent: () => {
        sentCalls += 1;
      },
    });
    expect(sentCalls).toBe(0);
  });
});
