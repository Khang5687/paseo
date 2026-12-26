import { expect, it, vi } from "vitest";
import { createReadyAtPush, type Opening } from "./model";

const CHAT = { serverId: "host", agentId: "agent" };

function started(opening: Opening | null) {
  let openWindow = () => {};
  const ready = createReadyAtPush({
    chat: CHAT,
    opening: () => opening,
    onWindow: (callback) => {
      openWindow = callback;
    },
  });
  return { ready, openWindow: () => openWindow() };
}

it("is out of the way at a start like any other", () => {
  const onWindow = vi.fn();
  const ready = createReadyAtPush({ chat: null, opening: () => null, onWindow });
  const visit = vi.fn();
  ready.whenSeen(visit);
  expect(visit).toHaveBeenCalledOnce();
  expect(ready.chat()).toBeNull();
  expect(ready.isGettingReady()).toBe(false);
  expect(onWindow).not.toHaveBeenCalled();
});

it("counts the visit once he taps the notification of the chat", () => {
  const { ready, openWindow } = started("same");
  const visit = vi.fn();
  const opened = vi.fn();
  ready.whenSeen(visit);
  ready.onOpened(opened);
  expect(visit).not.toHaveBeenCalled();
  expect(ready.chat()).toEqual(CHAT);
  openWindow();
  expect(visit).toHaveBeenCalledOnce();
  expect(opened).toHaveBeenCalledWith("same");
  expect(ready.chat()).toBeNull();
});

it.each(["icon", "other"] as const)("forgets the visit when he opens the app by %s", (opening) => {
  const { ready, openWindow } = started(opening);
  const visit = vi.fn();
  ready.whenSeen(visit);
  openWindow();
  expect(visit).not.toHaveBeenCalled();
  const next = vi.fn();
  ready.whenSeen(next);
  expect(next).toHaveBeenCalledOnce();
});

it.each(["same", "icon", "other"] as const)("runs once open: %s", (opening) => {
  const { ready, openWindow } = started(opening);
  const action = vi.fn();
  ready.whenOpen(action);
  expect(action).not.toHaveBeenCalled();
  openWindow();
  expect(action).toHaveBeenCalledOnce();
  ready.whenOpen(action);
  expect(action).toHaveBeenCalledTimes(2);
});

it("is over when the work ends, and still shows the chat until he opens the app", async () => {
  const { ready } = started(null);
  const changed = vi.fn();
  ready.subscribe(changed);
  ready.endWork();
  await ready.untilSettled;
  expect(changed).toHaveBeenCalledOnce();
  expect(ready.isGettingReady()).toBe(false);
  expect(ready.chat()).toEqual(CHAT);
});

it("is over when he opens the app during the work", async () => {
  const { ready, openWindow } = started("same");
  openWindow();
  await ready.untilSettled;
  expect(ready.isGettingReady()).toBe(false);
});
