import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { wrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  nat,
  oneof,
  property,
  string,
  tuple,
} from "fast-check";
import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { hostIndexFor, presentQueue } from "./view";

function item(id: string, patch: Partial<PaseoAgentQueueItem> = {}): PaseoAgentQueueItem {
  return {
    id,
    seq: 1,
    enqueuedAt: "2026-11-30T00:00:00.000Z",
    text: `message ${id}`,
    sender: { kind: "user" },
    held: false,
    state: "queued",
    ...patch,
  };
}

function present(
  items: PaseoAgentQueueItem[],
  options: {
    held?: boolean;
    heldReason?: string;
    busy?: string[];
    titles?: Record<string, string>;
    waitsForCompaction?: boolean;
  } = {},
) {
  return presentQueue(
    {
      status: "ready",
      held: options.held ?? false,
      heldReason: options.heldReason ?? null,
      items,
      busy: new Set(options.busy),
      takingBack: new Set(),
    },
    {
      t: i18n.t,
      agentTitle: (agentId) => options.titles?.[agentId] ?? null,
      providerLabel: (provider) => provider.toUpperCase(),
      waitsForCompaction: options.waitsForCompaction,
    },
  );
}

/** What the fork's scripts and agent-home open a message with, as the host gets it. */
const fromScript = (words: string) =>
  `<system-agent-home kind="script">\n${words}\n</system-agent-home>`;

const spoken = (words: string) => wrapSpokenInput(words, "dictation");

it("rule: a waiting message shows its words whole, never the tag a script or a voice put on it", () => {
  const words = oneof(
    constantFrom("#1 is READY.", "a < b > c", "<b>bold</b>", "Đổi màu 🙂", "one\n\ntwo\n  three"),
    string({ minLength: 1 }).filter((text) => text.trim() === text && text !== ""),
  );
  const sent = tuple(
    words,
    constantFrom(fromScript, spoken, (text: string) => text),
  );
  const run = property(array(sent, { minLength: 1, maxLength: 4 }), (messages) => {
    const { rows, notes } = present(
      messages.map(([text, wrap], index) => item(`m${index}`, { text: wrap(text) })),
    );
    const shown = [...rows, ...notes].sort((a, b) => a.hostIndex - b.hostIndex);
    expect(shown.map((row) => row.preview)).toEqual(messages.map(([text]) => text));
  });
  assertProperty(run);
});

it("rule: a message he moves lands where he put it among his own, and no note changes place", () => {
  const run = property(
    array(boolean(), { minLength: 1, maxLength: 9 }).filter((kinds) => kinds.includes(true)),
    nat(),
    nat(),
    (kinds, from, to) => {
      const sent = kinds.map((isHis, index) =>
        item(`m${index}`, { text: isHis ? `his ${index}` : fromScript(`note ${index}`) }),
      );
      const { rows, notes } = present(sent);
      const moved = rows[from % rows.length]!;
      const wanted = rows.map(({ id }) => id).filter((id) => id !== moved.id);
      wanted.splice(to % rows.length, 0, moved.id);

      // The host takes the message out and puts it back at the index it was given.
      const host = sent.filter(({ id }) => id !== moved.id);
      const index = hostIndexFor(rows, moved.id, to % rows.length);
      host.splice(index, 0, sent.find(({ id }) => id === moved.id)!);
      const after = present(host);
      expect(after.rows.map(({ id }) => id)).toEqual(wanted);
      expect(after.notes.map(({ id }) => id)).toEqual(notes.map(({ id }) => id));
    },
  );
  assertProperty(run);
});

describe("presentQueue", () => {
  it("shows a message's run results by name, not as the text the agent gets", () => {
    const run = "ran this command, stopped:\n```bash\n/opt/type-login shop --code\n```";
    const queue = present([
      item("a", { text: `look at this\n\n${run}` }),
      item("b", { text: "ran C7, exit 0" }),
    ]);
    expect(queue.rows.map((row) => row.preview)).toEqual([
      "look at this\ntype-login shop · stopped",
      "C7 · exit 0",
    ]);
  });

  it("lists a user message with its attachments and lets it be edited", () => {
    const queue = present([
      item("a", {
        text: "line one\nline two",
        attachments: [
          {
            type: "uploaded_file",
            id: "upload-1",
            fileName: "photo.png",
            mimeType: "image/png",
            size: 1,
            path: "/tmp/photo.png",
            role: "image",
          },
        ],
      }),
    ]);

    expect(queue.rows).toEqual([
      {
        id: "a",
        hostIndex: 0,
        icon: null,
        label: null,
        preview: "line one\nline two",
        attachmentLabel: "1 attachment",
        switchLabel: null,
        canEdit: true,
        disabled: false,
      },
    ]);
  });

  it("says which provider a queued message switches the chat to", () => {
    const [row] = present([item("a", { providerSwitch: { provider: "codex" } })]).rows;

    expect(row).toMatchObject({ switchLabel: "Switches to CODEX" });
  });

  it("names the agent that sent a message and does not offer Edit", () => {
    const sender = { kind: "agent_message" as const, agentId: "child", title: "Old title" };
    const [row] = present([item("a", { sender })], { titles: { child: "Reviewer" } }).notes;

    expect(row).toMatchObject({ icon: "agent", label: "Sent by Reviewer", canEdit: false });
  });

  it("says which hidden chat passed a message on, or that one did", () => {
    const relay = { kind: "agent_message" as const, agentId: "owner", title: "The owner" };
    const rows = present(
      [
        item("a", { sender: { ...relay, ownerRelay: { agentId: "coach" } } }),
        item("b", { sender: { ...relay, ownerRelay: {} } }),
      ],
      { titles: { coach: "Coach" } },
    ).rows;

    expect(rows.map((row) => row.label)).toEqual([
      "Sent by your hidden chat Coach",
      "Sent by a hidden chat",
    ]);
    expect(rows.map((row) => row.canEdit)).toEqual([false, false]);
  });

  it("falls back to the title the host recorded, then to the agent id", () => {
    const { notes } = present([
      item("a", { sender: { kind: "agent_message", agentId: "one", title: "Recorded" } }),
      item("b", { sender: { kind: "agent_message", agentId: "two" } }),
    ]);

    expect(notes.map((row) => row.label)).toEqual(["Sent by Recorded", "Sent by two"]);
  });

  it("labels each agent notification with what happened", () => {
    const events = ["finished", "errored", "permission-required", "closed"] as const;
    const { notes } = present(
      events.map((event) =>
        item(event, {
          text: "Agent child (Builder) finished.\n\n<agent-response>\nDone\n</agent-response>",
          sender: { kind: "agent_notification", agentId: "child", title: "Builder", event },
        }),
      ),
    );

    expect(notes.map((row) => row.label)).toEqual([
      "Builder finished",
      "Builder errored",
      "Builder needs permission",
      "Builder closed",
    ]);
    expect(notes[0]).toMatchObject({
      icon: "agent",
      canEdit: false,
      preview: "Agent child (Builder) finished. <agent-response> Done </agent-response>",
    });
  });

  it("shows a change request update with its URL, named for the forge", () => {
    const { notes } = present([
      item("pr", {
        sender: { kind: "change_request_update", url: "https://github.com/acme/app/pull/4" },
      }),
      item("mr", {
        sender: {
          kind: "change_request_update",
          url: "https://gitlab.com/acme/app/-/merge_requests/4",
        },
      }),
    ]);

    expect(notes).toMatchObject([
      {
        icon: "change_request",
        label: "PR update",
        preview: "https://github.com/acme/app/pull/4",
        canEdit: false,
      },
      { icon: "change_request", label: "MR update" },
    ]);
  });

  it("names the end of a command by its title, not by the output for the agent", () => {
    const { notes } = present([
      item("run-ended:paseo-run-1", {
        text: "Command output, sent by Paseo. C6 failed.",
        sender: {
          kind: "agent_message",
          agentId: "command",
          title: "C6 failed (exit 3), 41m 03s",
          commandEnded: {},
        },
      }),
    ]);

    expect(notes).toMatchObject([
      { icon: "command", label: "Command", preview: "C6 failed (exit 3), 41m 03s", canEdit: false },
    ]);
  });

  it("disables a row that is dispatching or already running a command", () => {
    const rows = present([item("a", { state: "dispatching" }), item("b"), item("c")], {
      busy: ["b"],
    }).rows;

    expect(rows.map((row) => row.disabled)).toEqual([true, true, false]);
  });

  it("says the queue is paused without naming a cause", () => {
    expect(present([item("a", { held: true })], { held: true }).notice).toBe(
      "Queue paused until you send a message",
    );
    expect(present([item("a")]).notice).toBeNull();
    expect(present([], { held: true }).notice).toBeNull();
  });

  it("says why, when the host could not start the queued messages", () => {
    expect(
      present([item("a", { held: true })], { held: true, heldReason: "usage limit reached" })
        .notice,
    ).toBe("Could not send: usage limit reached");
  });

  it("says that messages wait for the compaction, unless something else holds them", () => {
    const waiting = { waitsForCompaction: true };
    expect(present([item("a")], waiting).notice).toBe("Sends when compacting is done");
    expect(present([], waiting).notice).toBeNull();
    expect(present([item("a", { held: true })], { ...waiting, held: true }).notice).toBe(
      "Queue paused until you send a message",
    );
  });

  it("hides only dispatching rows whose ids are in deliveredIds and never hides handed-back queued rows", () => {
    // Dispatching row already committed to the live timeline hides together with the paused notice.
    const dispatchingDelivered = presentQueue(
      {
        status: "ready",
        held: true,
        heldReason: null,
        items: [
          item("a", { state: "dispatching", held: true }),
          item("b", { seq: 2, state: "queued", held: true }),
        ],
        busy: new Set(),
        takingBack: new Set(),
      },
      {
        t: i18n.t,
        agentTitle: () => null,
        providerLabel: (provider) => provider.toUpperCase(),
        deliveredIds: new Set(["a"]),
      },
    );
    expect(dispatchingDelivered.rows).toMatchObject([{ id: "b", hostIndex: 1 }]);
    expect(dispatchingDelivered.notice).toBeNull();

    // A row handed back to `state: "queued"` after a failed or stopped startTurn stays visible
    // with the paused notice even if its id appeared in the timeline.
    const handedBack = presentQueue(
      {
        status: "ready",
        held: true,
        heldReason: null,
        items: [item("a", { state: "queued", held: true })],
        busy: new Set(),
        takingBack: new Set(),
      },
      {
        t: i18n.t,
        agentTitle: () => null,
        providerLabel: (provider) => provider.toUpperCase(),
        deliveredIds: new Set(["a"]),
      },
    );
    expect(handedBack.rows.map((row) => row.id)).toEqual(["a"]);
    expect(handedBack.notice).toBe("Queue paused until you send a message");
  });
});
