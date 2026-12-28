import { assert as assertProperty, boolean, constantFrom, property, record } from "fast-check";
import { expect, test } from "vitest";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { agentSocketRefusal, createSocketAgentView } from "./session-view.js";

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

test("an agent's client does not see a heartbeat that prompts a hidden chat", () => {
  const entry = (id: string, agentId: string) => ({
    id,
    seq: 1,
    value: { id, target: { type: "agent", agentId } },
  });
  const message = {
    type: "heartbeat.live.sync.response",
    payload: { items: [entry("a", hidden), entry("b", "visible-chat")] },
  } as unknown as SessionOutboundMessage;
  expect(createSocketAgentView(storage, () => true).visible(message)).toEqual({
    type: "heartbeat.live.sync.response",
    payload: { items: [entry("b", "visible-chat")] },
  });
  expect(createSocketAgentView(storage, () => false).visible(message)).toBe(message);
});
