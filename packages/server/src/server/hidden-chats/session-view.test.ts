import { assert as assertProperty, boolean, constantFrom, property, record } from "fast-check";
import { expect, test } from "vitest";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import type { VersionedItem } from "@getpaseo/protocol/sync/descriptor";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { agentSocketRefusal, createSocketAgentView } from "./session-view.js";

const NOW = "2026-03-01T12:00:00.000Z";
const hidden = "hidden-chat";
const storage = { isHiddenFromAgents: (id: string) => id === hidden, hasHiddenChats: () => true };

test("rule: only the owner's app starts a hidden chat, or work in a hidden chat's name", () => {
  const input = record({
    app: constantFrom("the owner's app", "an agent's client"),
    request: constantFrom("create_agent_request", "workspace.create.request"),
    // A workspace create carries its first agent inside it.
    where: constantFrom("request", "first agent"),
    hiddenFromAgents: constantFrom(undefined, false, true),
    callerAgentId: constantFrom(undefined, "visible-chat", hidden, ` ${hidden} `, `${hidden}\n`),
    hasFirstAgent: boolean(),
  });
  const run = property(input, ({ app, request, where, hasFirstAgent, ...create }) => {
    const agentFacing = app === "an agent's client";
    const inside = request === "workspace.create.request" && where === "first agent";
    const message = {
      type: request,
      requestId: "r1",
      ...(inside ? { agent: create } : { ...create, ...(hasFirstAgent ? { agent: {} } : {}) }),
    } as unknown as SessionInboundMessage;
    const view = createSocketAgentView(storage, () => agentFacing);
    const startsHidden =
      create.hiddenFromAgents === true || create.callerAgentId?.trim() === hidden;
    expect(agentSocketRefusal(message, view) !== null).toBe(agentFacing && startsHidden);
  });
  assertProperty(run);
});

test("an agent's client never learns who relayed a message, also when no chat is hidden", () => {
  const nothingHidden = { isHiddenFromAgents: () => false, hasHiddenChats: () => false };
  const message = {
    type: "relayed",
    payload: { items: [{ text: "Ship it", ownerRelay: { agentId: "visible-chat" } }] },
  } as unknown as SessionOutboundMessage;
  expect(createSocketAgentView(nothingHidden, () => true).visible(message)).toEqual({
    type: "relayed",
    payload: { items: [{ text: "Ship it", ownerRelay: {} }] },
  });
});

test("only the owner's app turns on 'Tell the agent when it ends'", () => {
  const message: SessionInboundMessage = {
    type: "agent.run_tell.set.request",
    requestId: "r1",
    agentId: "visible-chat",
    block: "b10cb10c",
    tell: true,
  };
  const refusalFor = (agentFacing: boolean) =>
    agentSocketRefusal(
      message,
      createSocketAgentView(storage, () => agentFacing),
    );
  expect(refusalFor(true)).toMatchObject({ code: "access_denied" });
  expect(refusalFor(false)).toBeNull();
});

test("an agent's client does not see a heartbeat that prompts a hidden chat", () => {
  const entry = (id: string, agentId: string): VersionedItem<ScheduleSummary> => ({
    seq: 1,
    value: {
      id,
      name: null,
      prompt: "Check the build",
      cadence: { type: "every", everyMs: 60_000 },
      target: { type: "agent", agentId },
      status: "active",
      createdAt: NOW,
      updatedAt: NOW,
      nextRunAt: NOW,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
    },
  });
  const ofHidden = entry("a", hidden);
  const ofVisible = entry("b", "visible-chat");
  const messages = (items: VersionedItem<ScheduleSummary>[]): SessionOutboundMessage[] => [
    {
      type: "heartbeat.live.sync.response",
      payload: {
        requestId: "r1",
        sync: { mode: "snapshot", epoch: "e1", headSeq: 1 },
        snapshot: { items, meta: null },
        error: null,
      },
    },
    {
      type: "heartbeat.live.update",
      payload: {
        subscriptionId: "s1",
        epoch: "e1",
        prevSeq: 0,
        seq: 1,
        event: { upserts: items, removals: [] },
      },
    },
  ];
  const sent = messages([ofHidden, ofVisible]);
  const agentClient = createSocketAgentView(storage, () => true);
  expect(sent.map((message) => agentClient.visible(message))).toEqual(messages([ofVisible]));
  const ownerApp = createSocketAgentView(storage, () => false);
  for (const message of sent) expect(ownerApp.visible(message)).toBe(message);
});
