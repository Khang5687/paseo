/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFirstPage } from "./use-first-page";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const nextFrame = () => act(() => vi.advanceTimersToNextFrame());

it("builds the first ones until they are drawn, then the whole list", () => {
  const { result } = renderHook(() => useFirstPage(10, 3));
  expect(result.current).toBe(3);
  nextFrame();
  expect(result.current).toBe(3);
  nextFrame();
  expect(result.current).toBe(10);
});

it("never leaves out what comes later", () => {
  const { result, rerender } = renderHook(({ count }) => useFirstPage(count, 3), {
    initialProps: { count: 1 },
  });
  expect(result.current).toBe(1);
  nextFrame();
  nextFrame();
  rerender({ count: 7 });
  expect(result.current).toBe(7);
  rerender({ count: 2 });
  expect(result.current).toBe(2);
});
