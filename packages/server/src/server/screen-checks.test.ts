import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCREEN_CHECK_DELAY_MS, SCREEN_CHECK_TIMEOUT_MS, ScreenChecks } from "./screen-checks.js";

describe("ScreenChecks", () => {
  let asked: Array<{ client: object; requestId: string }>;
  let pushed: string[];
  let checks: ScreenChecks<object>;
  const mac = {};
  const alert = (name: string) =>
    checks.add(mac, async () => {
      pushed.push(name);
    });

  beforeEach(() => {
    vi.useFakeTimers();
    asked = [];
    pushed = [];
    checks = new ScreenChecks((client, requestId) => asked.push({ client, requestId }));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks once for each alert, when a closing lid had time to lock the screen", () => {
    alert("one");
    vi.advanceTimersByTime(SCREEN_CHECK_DELAY_MS - 1);
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(asked).toHaveLength(1);
    checks.answer(mac, asked[0].requestId, false);
    vi.advanceTimersByTime(60_000);
    expect(asked).toHaveLength(1);
    expect(pushed).toEqual([]);
  });

  it("pushes once when the screen is locked", () => {
    alert("one");
    vi.advanceTimersByTime(SCREEN_CHECK_DELAY_MS);
    checks.answer(mac, asked[0].requestId, true);
    checks.answer(mac, asked[0].requestId, true);
    vi.advanceTimersByTime(60_000);
    expect(pushed).toEqual(["one"]);
  });

  it("pushes once when no answer comes in time, also when it comes later", () => {
    alert("one");
    vi.advanceTimersByTime(SCREEN_CHECK_DELAY_MS + SCREEN_CHECK_TIMEOUT_MS);
    expect(pushed).toEqual(["one"]);
    checks.answer(mac, asked[0].requestId, true);
    expect(pushed).toEqual(["one"]);
  });

  it("takes an answer only from the computer it asked", () => {
    alert("one");
    vi.advanceTimersByTime(SCREEN_CHECK_DELAY_MS);
    checks.answer({}, asked[0].requestId, false);
    vi.advanceTimersByTime(SCREEN_CHECK_TIMEOUT_MS);
    expect(pushed).toEqual(["one"]);
  });

  it("pushes what waits for an answer when the daemon stops, once", async () => {
    alert("one");
    vi.advanceTimersByTime(SCREEN_CHECK_DELAY_MS);
    alert("two");
    await checks.releaseAll();
    vi.advanceTimersByTime(60_000);
    expect(pushed).toEqual(["one", "two"]);
  });
});
