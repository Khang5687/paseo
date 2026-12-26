import { expect, it, vi } from "vitest";
import { sendReadyLog } from "./log";

const entry = (id: string, serverId: string) => ({
  id,
  serverId,
  agentId: "agent",
  device: "phone",
  at: 1,
  outcome: "ready",
  charging: false,
});

it("sends each host its own entries and keeps those of a host that is away", async () => {
  const sent = vi.fn();
  const send = vi.fn(async (serverId: string) => serverId === "here");
  const log = [entry("a", "here"), entry("b", "away"), entry("c", "here"), { id: "broken" }];
  await sendReadyLog({ unsent: () => JSON.stringify(log), sent, send });
  expect(send.mock.calls.map(([serverId]) => serverId)).toEqual(["here", "away"]);
  expect(sent).toHaveBeenCalledOnce();
  // Word for word: the phone finds the entries that changed since by their text.
  expect(sent).toHaveBeenCalledWith(JSON.stringify([log[0], log[2]]));
});

it("sends nothing without work", async () => {
  const send = vi.fn();
  await sendReadyLog({ unsent: () => "[]", sent: vi.fn(), send });
  expect(send).not.toHaveBeenCalled();
});
