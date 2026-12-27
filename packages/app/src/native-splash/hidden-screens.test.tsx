/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onHiddenScreensDue, useFirstScreenAwaitsHost } from ".";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The first screen is there; `isAsking` says whether its host still owes it an answer. */
async function firstScreen({ isAsking }: { isAsking: boolean }) {
  const screen = renderHook(({ active }: { active: boolean }) => useFirstScreenAwaitsHost(active), {
    initialProps: { active: isAsking },
  });
  const build = vi.fn();
  const callOff = onHiddenScreensDue(build);
  await vi.advanceTimersByTimeAsync(0);
  return {
    build,
    callOff,
    answer: () => act(() => screen.rerender({ active: false })),
    leave: () => act(() => screen.unmount()),
  };
}

it("builds the hidden screens a moment after the first one", async () => {
  const { build } = await firstScreen({ isAsking: false });
  await vi.advanceTimersByTimeAsync(299);
  expect(build).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(build).toHaveBeenCalledOnce();
});

it("waits while the first screen's host still owes an answer", async () => {
  const { build, answer } = await firstScreen({ isAsking: true });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(build).not.toHaveBeenCalled();
  answer();
  await vi.advanceTimersByTimeAsync(300);
  expect(build).toHaveBeenCalledOnce();
});

it("stops waiting for the host when he leaves the first screen", async () => {
  const { build, leave } = await firstScreen({ isAsking: true });
  leave();
  await vi.advanceTimersByTimeAsync(300);
  expect(build).toHaveBeenCalledOnce();
});

it("builds them after five seconds when the host never answers", async () => {
  const { build } = await firstScreen({ isAsking: true });
  await vi.advanceTimersByTimeAsync(4_999);
  expect(build).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(build).toHaveBeenCalledOnce();
});

it("does nothing once called off", async () => {
  const { build, callOff } = await firstScreen({ isAsking: false });
  callOff();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(build).not.toHaveBeenCalled();
});
