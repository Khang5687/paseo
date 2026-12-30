import { afterEach, expect, test } from "vitest";
import {
  queuedItem,
  queueOf,
  startAgentQueueDaemon,
  type AgentQueueDaemon,
} from "@/test/agent-queue-daemon";
import { createAgentQueueModel } from "./model";

const daemons: AgentQueueDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.close()));
});

/** An observed queue model over a daemon that already holds the given rows. */
async function observeQueue(
  queue = queueOf("a", "b"),
  options?: Parameters<typeof startAgentQueueDaemon>[0],
) {
  const daemon = await startAgentQueueDaemon(options);
  daemons.push(daemon);
  await daemon.publish("agent", queue);
  const model = createAgentQueueModel({ serverId: "host", agentId: "agent", host: daemon.host });
  model.subscribe(() => {});
  await daemon.settle();
  const rowIds = () => model.getSnapshot().items.map((entry) => entry.id);
  return { daemon, model, rowIds };
}

test("shows the queue the host holds and follows its changes", async () => {
  const held = { held: true, items: [queuedItem("a", { held: true })] };
  const { daemon, model, rowIds } = await observeQueue(held);
  expect(model.getSnapshot()).toEqual({
    status: "ready",
    ...held,
    heldReason: null,
    busy: new Set(),
    takingBack: new Set(),
  });
  expect(model.getSnapshot()).toBe(model.getSnapshot());

  await daemon.publish("agent", queueOf("b"));
  await daemon.settle();

  expect(rowIds()).toEqual(["b"]);
  expect(model.getSnapshot().held).toBe(false);
});

test("releases the host subscription while inactive and catches up on its changes", async () => {
  const { daemon, model, rowIds } = await observeQueue();

  model.setActive(false);
  await daemon.settle();
  expect(daemon.liveSubscriptions()).toEqual([]);
  expect(model.getSnapshot().status).toBe("stale");
  expect(rowIds()).toEqual(["a", "b"]);

  await daemon.publish("agent", queueOf("b", "c"));
  model.setActive(true);
  await daemon.settle();
  expect(daemon.syncAnswers()).toEqual(["snapshot", "changes"]);
  expect(model.getSnapshot().status).toBe("ready");
  expect(rowIds()).toEqual(["b", "c"]);
});

test("reads the queue again on a retry after a failed read", async () => {
  const daemon = await startAgentQueueDaemon();
  daemons.push(daemon);
  await daemon.publish("agent", queueOf("a"));
  daemon.failNextSync("queue unavailable");
  const model = createAgentQueueModel({ serverId: "host", agentId: "agent", host: daemon.host });
  model.subscribe(() => {});
  await daemon.settle();
  expect(model.getSnapshot().status).toBe("retrying");
  expect(daemon.syncAnswers()).toEqual(["error"]);

  model.retry();
  await daemon.settle();

  expect(daemon.syncAnswers()).toEqual(["error", "snapshot"]);
  expect(model.getSnapshot()).toMatchObject({ status: "ready", items: [queuedItem("a")] });
});

test("marks a row busy while it is withdrawn, then hides it ahead of the host update", async () => {
  const { daemon, model, rowIds } = await observeQueue();

  const first = model.withdraw("a");
  const second = model.withdraw("a");
  expect(model.getSnapshot().busy).toEqual(new Set(["a"]));

  expect(await first).toEqual({ withdrawn: true, item: queuedItem("a") });
  expect(await second).toBeNull();
  expect(daemon.commands()).toHaveLength(1);
  expect(model.getSnapshot().busy).toEqual(new Set());
  expect(rowIds()).toEqual(["b"]);
  expect(await model.withdraw("a")).toBeNull();

  // A later change to the row is the host's truth again.
  await daemon.publish("agent", {
    held: false,
    items: [queuedItem("a", { text: "edited" }), queuedItem("b", { seq: 2 })],
  });
  await daemon.settle();
  expect(rowIds()).toEqual(["a", "b"]);
});

test("hides a withdrawn row even when an older update overtakes the answer", async () => {
  const { daemon, model, rowIds } = await observeQueue();

  daemon.holdCommands();
  const result = model.withdraw("a");
  await daemon.publish("agent", queueOf("a", "b", "c"));
  daemon.releaseCommands();
  await result;
  await daemon.settle();

  expect(rowIds()).toEqual(["b", "c"]);
});

test("optimistic cancel hides the row immediately and restores it if the host refuses", async () => {
  const { daemon, model, rowIds } = await observeQueue();

  daemon.holdCommands();
  const pending = model.withdraw("a", { optimistic: true });
  expect(rowIds()).toEqual(["b"]);

  daemon.refuseWithdrawals("already_dispatching");
  daemon.releaseCommands();
  expect(await pending).toEqual({ withdrawn: false, reason: "already_dispatching" });
  expect(rowIds()).toEqual(["a", "b"]);
});

test("optimistic promote marks the target dispatching, keeps held steady until host answers, and rolls back if refused", async () => {
  const { daemon, model, rowIds } = await observeQueue({
    held: true,
    items: [queuedItem("a", { held: true }), queuedItem("b", { seq: 2, held: true })],
  });

  daemon.holdCommands();
  const pending = model.promote("b", "interrupt");
  // Preserves held: true so the paused banner does not drop before the host dispatches a prompt.
  expect(model.getSnapshot().held).toBe(true);
  expect(rowIds()).toEqual(["a", "b"]);
  expect(model.getSnapshot().items.find((item) => item.id === "b")?.state).toBe("dispatching");

  daemon.refusePromotions("already_dispatching");
  daemon.releaseCommands();
  expect(await pending).toEqual({ promoted: false, reason: "already_dispatching" });
  expect(model.getSnapshot().held).toBe(true);
  expect(rowIds()).toEqual(["a", "b"]);
  expect(model.getSnapshot().items.find((item) => item.id === "b")?.state).toBe("queued");
});

test("optimistic promote does not trigger a redundant sync request on new or legacy daemons", async () => {
  const { daemon, model } = await observeQueue(queueOf("a"));
  daemon.setPromoteDispatchedIds(["a"]);
  const requestsBefore = daemon.requestCount();

  expect(await model.promote("a", "steer")).toEqual({
    promoted: true,
    dispatchedIds: ["a"],
  });
  await daemon.settle();

  // Only the promote command itself should have gone over the wire — no catch-up sync request.
  expect(daemon.requestCount()).toBe(requestsBefore + 1);
  expect(model.getSnapshot().items).toEqual([]);
});

test("keeps the row when the host already started sending it", async () => {
  const { daemon, model, rowIds } = await observeQueue();
  daemon.refuseWithdrawals("already_dispatching");

  expect(await model.withdraw("a")).toEqual({ withdrawn: false, reason: "already_dispatching" });

  expect(rowIds()).toEqual(["a", "b"]);
  expect(model.getSnapshot().busy).toEqual(new Set());
});

test("takes no command for a dispatching or absent row", async () => {
  const { daemon, model } = await observeQueue({
    held: false,
    items: [queuedItem("a", { state: "dispatching" })],
  });

  expect(await model.withdraw("a")).toBeNull();
  expect(await model.promote("missing", "steer")).toBeNull();
  expect(daemon.commands()).toEqual([]);
});

test("promotes a row with the chosen send behavior", async () => {
  const { daemon, model } = await observeQueue();

  expect(await model.promote("b", "interrupt")).toEqual({ promoted: true });

  expect(daemon.commands()).toMatchObject([
    {
      type: "agent.queue.promote.request",
      agentId: "agent",
      messageId: "b",
      activeTurnBehavior: "interrupt",
    },
  ]);
});

// Fork: drag to reorder.
test("optimistic move shows the row in its new place and keeps it there once the host agrees", async () => {
  const { daemon, model, rowIds } = await observeQueue(queueOf("a", "b", "c"));

  daemon.holdCommands();
  const pending = model.move("c", 0);
  expect(rowIds()).toEqual(["c", "a", "b"]);
  expect(model.getSnapshot().busy).toEqual(new Set(["c"]));

  daemon.releaseCommands();
  expect(await pending).toEqual({ done: true });
  await daemon.settle();
  expect(rowIds()).toEqual(["c", "a", "b"]);
  expect(daemon.commands()).toMatchObject([
    { type: "agent.queue.move.request", agentId: "agent", messageId: "c", toIndex: 0 },
  ]);
});

test("a refused move puts the row back", async () => {
  const { daemon, model, rowIds } = await observeQueue(queueOf("a", "b"));

  daemon.holdCommands();
  const pending = model.move("b", 0);
  expect(rowIds()).toEqual(["b", "a"]);
  await daemon.publish("agent", queueOf("a"));
  daemon.releaseCommands();
  expect(await pending).toEqual({ done: false, reason: "not_found" });
  expect(rowIds()).toEqual(["a"]);
});

// Fork: pause and resume.
test("keeps the host's reason for a failed start until he resumes the queue", async () => {
  const { daemon, model } = await observeQueue({
    held: true,
    heldReason: "usage limit reached",
    items: [queuedItem("a", { held: true })],
  });
  expect(model.getSnapshot().heldReason).toBe("usage limit reached");
  daemon.holdCommands();
  const resuming = model.setPaused(false);
  expect(model.getSnapshot()).toMatchObject({ held: false, heldReason: null });
  daemon.releaseCommands();
  await resuming;
});

test("pause shows the queue held at once, and resume releases it", async () => {
  const { daemon, model } = await observeQueue();

  daemon.holdCommands();
  const pausing = model.setPaused(true);
  expect(model.getSnapshot().held).toBe(true);
  daemon.releaseCommands();
  expect(await pausing).toBe(true);
  await daemon.settle();
  expect(model.getSnapshot().held).toBe(true);

  expect(await model.setPaused(false)).toBe(false);
  await daemon.settle();
  expect(model.getSnapshot().held).toBe(false);
  expect(daemon.commands()).toMatchObject([
    { type: "agent.queue.set_paused.request", paused: true },
    { type: "agent.queue.set_paused.request", paused: false },
  ]);
});

test("rejects a command and releases the row while the host is disconnected", async () => {
  const { daemon, model, rowIds } = await observeQueue();
  await daemon.disconnect();
  await daemon.settle();

  await expect(model.withdraw("a")).rejects.toThrow("Host disconnected");

  expect(daemon.commands()).toEqual([]);
  expect(model.getSnapshot()).toMatchObject({ status: "stale", busy: new Set() });
  expect(rowIds()).toEqual(["a", "b"]);
});

test("has no queue and asks nothing of a host without the feature", async () => {
  const { daemon, model } = await observeQueue(queueOf("a"), { features: {} });

  expect(model.getSnapshot()).toMatchObject({ status: "ready", items: [] });
  expect(daemon.requestCount()).toBe(0);
});
