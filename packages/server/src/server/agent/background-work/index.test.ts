import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  property,
  record,
} from "fast-check";
import { describe, expect, test } from "vitest";

import { AgentBackgroundWorkStore } from "./index.js";

const T0 = "2026-10-06T10:00:00.000Z";
const T1 = "2026-10-06T10:05:00.000Z";

test("rule: only work that does something now counts as running, whatever comes and goes", () => {
  const change = record({
    id: constantFrom("1", "2", "3"),
    namespace: constantFrom("shell", "change-request-watch", "heartbeat"),
    leaves: boolean(),
  });
  assertProperty(
    property(array(change, { minLength: 1, maxLength: 12 }), (changes) => {
      const store = new AgentBackgroundWorkStore();
      const shells = new Set<string>();
      const waiting = new Set<string>();
      for (const { id, namespace, leaves } of changes) {
        const agentId = "agent-a";
        if (namespace === "shell") {
          if (leaves) shells.delete(id);
          else shells.add(id);
          const inputs = [...shells].map((shell) => ({
            id: shell,
            kind: "shell",
            description: null,
          }));
          store.apply(agentId, inputs, T0);
          continue;
        }
        const key = `${namespace}:${id}`;
        if (leaves) {
          waiting.delete(key);
          store.removeDaemonBackgroundWork({ agentId, namespace, id });
          continue;
        }
        waiting.add(key);
        store.setDaemonBackgroundWork({
          agentId,
          namespace,
          id,
          kind: namespace,
          description: null,
          startedAt: T0,
          countsAsRunning: false,
          stop: async () => {},
        });
      }

      const summary = store.summary("agent-a");
      expect(summary?.count ?? 0).toBe(shells.size + waiting.size);
      expect(summary?.runningCount ?? summary?.count ?? 0).toBe(shells.size);
      const running = store.list("agent-a").filter((item) => !item.idle);
      expect(running.map((item) => item.id).toSorted()).toEqual([...shells].toSorted());
    }),
  );
});

describe("AgentBackgroundWorkStore", () => {
  test("stamps new items and keeps their start time across replacements", () => {
    const store = new AgentBackgroundWorkStore();

    expect(
      store.apply("agent-a", [{ id: "bash-1", kind: "shell", description: "sleep 20" }], T0),
    ).toEqual([{ id: "bash-1", kind: "shell", description: "sleep 20", startedAt: T0 }]);

    expect(
      store.apply(
        "agent-a",
        [
          { id: "bash-1", kind: "shell", description: "sleep 20" },
          { id: "task-1", kind: "other", description: null },
        ],
        T1,
      ),
    ).toEqual([
      { id: "bash-1", kind: "shell", description: "sleep 20", startedAt: T0 },
      { id: "task-1", kind: "other", description: null, startedAt: T1 },
    ]);
  });

  test("returns null when the replacement changes nothing", () => {
    const store = new AgentBackgroundWorkStore();
    store.apply("agent-a", [{ id: "bash-1", kind: "shell", description: "sleep 20" }], T0);

    expect(
      store.apply("agent-a", [{ id: "bash-1", kind: "shell", description: "sleep 20" }], T1),
    ).toBeNull();
    expect(store.apply("agent-b", [], T1)).toEqual([]);
    expect(store.apply("agent-b", [], T1)).toBeNull();
  });

  test("distinguishes an unknown inventory from an observed empty inventory", () => {
    const store = new AgentBackgroundWorkStore();
    expect(store.summary("agent-a")).toBeUndefined();
    store.apply("agent-a", []);
    expect(store.summary("agent-a")).toEqual({ count: 0 });
    store.clear("agent-a");
    expect(store.summary("agent-a")).toBeUndefined();
  });

  test("counts the heartbeats among daemon work, apart from what counts as running", () => {
    const store = new AgentBackgroundWorkStore();
    const stop = async () => {};
    const heartbeat = (id: string) => ({
      agentId: "agent-a",
      namespace: "heartbeat" as const,
      id,
      kind: "heartbeat",
      description: null,
      startedAt: T0,
      countsAsRunning: false,
      stop,
    });
    store.apply("agent-a", [{ id: "bash-1", kind: "shell", description: null }], T0);
    store.setDaemonBackgroundWork(heartbeat("hb-1"));
    store.setDaemonBackgroundWork(heartbeat("hb-2"));
    store.setDaemonBackgroundWork({
      agentId: "agent-a",
      namespace: "change-request-watch",
      id: "pr-1",
      kind: "change-request-watch",
      description: null,
      startedAt: T0,
      countsAsRunning: false,
      stop,
    });

    expect(store.summary("agent-a")).toEqual({ count: 4, runningCount: 1, heartbeatCount: 2 });

    store.removeDaemonBackgroundWork({ agentId: "agent-a", namespace: "heartbeat", id: "hb-1" });
    expect(store.summary("agent-a")).toEqual({ count: 3, runningCount: 1, heartbeatCount: 1 });

    store.removeDaemonBackgroundWork({ agentId: "agent-a", namespace: "heartbeat", id: "hb-2" });
    expect(store.summary("agent-a")).toEqual({ count: 2, runningCount: 1 });
  });

  test("keeps the first occurrence of a duplicated id", () => {
    const store = new AgentBackgroundWorkStore();

    expect(
      store.apply(
        "agent-a",
        [
          { id: "bash-1", kind: "shell", description: "first" },
          { id: "bash-1", kind: "shell", description: "second" },
        ],
        T0,
      ),
    ).toEqual([{ id: "bash-1", kind: "shell", description: "first", startedAt: T0 }]);
  });

  test("scopes lists per agent and clears one agent", () => {
    const store = new AgentBackgroundWorkStore();
    store.apply("agent-a", [{ id: "bash-1", kind: "shell", description: null }], T0);
    store.apply("agent-b", [{ id: "bash-2", kind: "shell", description: null }], T0);

    expect(store.clear("agent-a")).toEqual([]);
    expect(store.clear("agent-a")).toBeNull();
    expect(store.list("agent-a")).toEqual([]);
    expect(store.list("agent-b")).toHaveLength(1);
  });

  test("keeps only the wire fields of each input", () => {
    const store = new AgentBackgroundWorkStore();
    const input = { id: "bash-1", kind: "shell", description: null, pid: 4242 };

    expect(store.apply("agent-a", [input], T0)).toEqual([
      { id: "bash-1", kind: "shell", description: null, startedAt: T0 },
    ]);
  });

  test("list returns a copy", () => {
    const store = new AgentBackgroundWorkStore();
    store.apply("agent-a", [{ id: "bash-1", kind: "shell", description: null }], T0);

    store.list("agent-a").pop();

    expect(store.list("agent-a")).toHaveLength(1);
  });
});

test("stop tokens follow a live item and change when an id is reused", () => {
  const store = new AgentBackgroundWorkStore();
  const input = { id: "1", kind: "shell", description: null, canStop: true };
  const first = store.apply("agent", [input], T0)![0];
  expect(first.stopToken).toBeTruthy();
  expect(store.apply("agent", [input], T1)).toBeNull();
  store.apply("agent", []);
  const second = store.apply("agent", [input], T0)![0];
  expect(second.stopToken).not.toBe(first.stopToken);
});

test("revokes a stop token while inventory ownership is being re-established", () => {
  const store = new AgentBackgroundWorkStore();
  const item = { id: "1", kind: "shell", description: null, canStop: true };
  const first = store.apply("agent", [item])![0];
  const stale = store.apply("agent", [{ ...item, canStop: false }])![0];
  expect(stale.stopToken).toBeUndefined();
  expect(store.apply("agent", [item])![0].stopToken).not.toBe(first.stopToken);
});

test("names the waited job in the summary and republishes when only its output moves", () => {
  const store = new AgentBackgroundWorkStore();
  const job = { id: "bg_1", kind: "shell", description: null, command: "npm test" };
  const [item] = store.apply("agent", [{ ...job, outputTail: ["1 passed"], waitedOn: true }])!;
  expect(store.summary("agent")).toEqual({
    count: 1,
    waitingOn: { itemId: item.id, title: "npm test" },
  });
  expect(store.apply("agent", [{ ...job, outputTail: ["2 passed"], waitedOn: true }])).toEqual([
    expect.objectContaining({ outputTail: ["2 passed"], waitedOn: true }),
  ]);
  store.apply("agent", [job]);
  expect(store.summary("agent")).toEqual({ count: 1 });
});

test("publishes command changes without replacing a live item's identity", () => {
  const store = new AgentBackgroundWorkStore();
  const item = {
    id: "1",
    kind: "monitor",
    description: "Watch build",
    command: "tail -f build.log",
    canStop: true,
  };
  const first = store.apply("agent", [item], T0)![0];
  expect(first.command).toBe("tail -f build.log");
  const changed = store.apply("agent", [{ ...item, command: "tail -f other.log" }], T1)![0];
  expect(changed).toMatchObject({
    command: "tail -f other.log",
    startedAt: T0,
    stopToken: first.stopToken,
  });
});

test("a watch that does not count as running is marked idle on its item and in the summary", () => {
  const store = new AgentBackgroundWorkStore();
  const base = {
    agentId: "agent-a",
    namespace: "change-request-watch",
    kind: "monitor",
    description: "Watch PR 1",
    startedAt: T0,
    stop: async () => {},
  } as const;
  store.setDaemonBackgroundWork({ ...base, id: "w1", countsAsRunning: false });
  const items = store.setDaemonBackgroundWork({ ...base, id: "w2" });
  expect(items?.map((item) => [item.id, item.idle])).toEqual([
    ["daemon:change-request-watch:w1", true],
    ["daemon:change-request-watch:w2", undefined],
  ]);
  expect(store.summary("agent-a")).toMatchObject({ count: 2, runningCount: 1 });
});
