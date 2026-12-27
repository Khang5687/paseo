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

it("builds the first ones, then one more in each frame", () => {
  const { result } = renderHook(() => useFirstPage(5, 3));
  expect(result.current).toBe(3);
  nextFrame();
  expect(result.current).toBe(4);
  nextFrame();
  expect(result.current).toBe(5);
});

it("leaves nothing out once the whole list was there", () => {
  const { result, rerender } = renderHook(({ count }) => useFirstPage(count, 3), {
    initialProps: { count: 4 },
  });
  nextFrame();
  rerender({ count: 9 });
  expect(result.current).toBe(9);
  rerender({ count: 2 });
  expect(result.current).toBe(2);
});

it("follows a list that changes before the whole of it is there", () => {
  const { result, rerender } = renderHook(({ count }) => useFirstPage(count, 3), {
    initialProps: { count: 9 },
  });
  nextFrame();
  rerender({ count: 2 });
  expect(result.current).toBe(2);
  nextFrame();
  rerender({ count: 9 });
  expect(result.current).toBe(9);
});
