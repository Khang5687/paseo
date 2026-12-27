import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createNewsWhileAlive } from "./alive";

const CHAT = { serverId: "host", agentId: "agent" };

function background({ isOnScreen = false } = {}) {
  let settle = { taken: () => {}, failed: (_error: Error) => {} };
  let open = () => {};
  const steps: string[] = [];
  const news = (name: string) => (_chat: unknown, signal?: AbortSignal) => {
    steps.push(name);
    signal?.addEventListener("abort", () => steps.push("stop waiting"));
    return new Promise<void>((taken, failed) => {
      settle = { taken, failed };
    });
  };
  const alive = createNewsWhileAlive({
    openHost: (serverId) => {
      steps.push(`open ${serverId}`);
      return async () => void steps.push(`close ${serverId}`);
    },
    isOnScreen: () => isOnScreen,
    newsTaken: news("wait"),
    readNews: news("read"),
    onOpened: (callback) => {
      open = callback;
      return () => void (open = () => {});
    },
    mostMs: 14_000,
    drawMs: 300,
  });
  return {
    alive,
    steps,
    taken: () => settle.taken(),
    failed: () => settle.failed(new Error("the host is away")),
    open: () => open(),
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("opens the link first, reads the chat, gives React time to draw, and closes the link", async () => {
  const { alive, steps, taken } = background();
  const outcome = alive.load(CHAT);
  expect(steps).toEqual(["open host", "read"]);
  expect(alive.isLoading()).toBe(true);
  taken();
  await vi.advanceTimersByTimeAsync(299);
  expect(steps).toEqual(["open host", "read"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(await outcome).toBe("ready");
  expect(steps).toEqual(["open host", "read", "stop waiting", "close host"]);
  expect(alive.isLoading()).toBe(false);
});

it("lets the chat he left the app on take its news as if he looked, and no other", async () => {
  const left = background({ isOnScreen: true });
  const changed = vi.fn();
  left.alive.subscribe(changed);
  const outcome = left.alive.load(CHAT);
  expect(left.steps).toEqual(["open host", "wait"]);
  expect(left.alive.isCatchingUp("host")).toBe(true);
  expect(changed).toHaveBeenCalledOnce();
  left.taken();
  await vi.advanceTimersByTimeAsync(300);
  expect(await outcome).toBe("ready");
  expect(left.alive.isCatchingUp("host")).toBe(false);

  const other = background();
  void other.alive.load(CHAT);
  expect(other.alive.isCatchingUp("host")).toBe(false);
});

it("ends when the host does not answer, and when it answers with an error", async () => {
  const silent = background();
  const late = silent.alive.load(CHAT);
  await vi.advanceTimersByTimeAsync(14_000);
  expect(await late).toBe("too long");
  expect(silent.steps).toContain("stop waiting");
  expect(silent.steps.at(-1)).toBe("close host");

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const away = background();
  const broken = away.alive.load(CHAT);
  away.failed();
  expect(await broken).toBe("failed");
  expect(away.steps.at(-1)).toBe("close host");
  warn.mockRestore();
});

it("is over the moment he opens the app: he may leave again before the news are in", async () => {
  const { alive, open } = background({ isOnScreen: true });
  const outcome = alive.load(CHAT);
  open();
  expect(alive.isLoading()).toBe(false);
  expect(alive.isCatchingUp("host")).toBe(false);
  expect(await outcome).toBe("opened");
});
