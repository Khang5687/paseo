import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  nat,
  property,
  record,
} from "fast-check";
import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import { pickChatForTerminal } from "./pick-chat";

function agent(id: string, fields: Partial<Agent> = {}): [string, Agent] {
  return [
    id,
    {
      id,
      serverId: "host-a",
      workspaceId: "ws-1",
      parentAgentId: null,
      labels: {},
      ...fields,
    } as Agent,
  ];
}

function otherChat(chat: { workspaceId: string; archived: boolean }, index: number) {
  return agent(`other-${index}`, {
    workspaceId: chat.workspaceId,
    archivedAt: chat.archived ? new Date(0) : null,
  });
}

describe("pickChatForTerminal", () => {
  it("rule: a terminal popped out of an open chat can go back to that chat, whatever else is open", () => {
    assertProperty(
      property(
        array(record({ workspaceId: constantFrom("ws-1", "ws-2"), archived: boolean() }), {
          maxLength: 5,
        }),
        nat({ max: 5 }),
        (others, place) => {
          const entries = others.map(otherChat);
          entries.splice(place, 0, agent("chat"));
          expect(
            pickChatForTerminal({
              agents: new Map(entries),
              workspaceId: "ws-1",
              poppedFrom: "chat",
            }),
          ).toBe("chat");
        },
      ),
    );
  });

  it("falls back to the workspace's only chat, and to none when there are two", () => {
    const only = new Map([
      agent("chat"),
      agent("helper", { parentAgentId: "chat" }),
      agent("old", { archivedAt: new Date(0) }),
      agent("elsewhere", { workspaceId: "ws-2" }),
    ]);
    const pick = (agents: Map<string, Agent>, poppedFrom?: string) =>
      pickChatForTerminal({ agents, workspaceId: "ws-1", poppedFrom });
    expect(pick(only)).toBe("chat");
    expect(pick(only, "old")).toBe("chat");
    expect(pick(new Map([...only, agent("second")]))).toBeNull();
  });
});
