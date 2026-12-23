/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_FILE_DELAY_MS, useFirstFileAhead } from "./first-file-ahead";

describe("useFirstFileAhead", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits a moment each time the panel becomes the one that opens next", () => {
    const hook = renderHook((opensNext: boolean) => useFirstFileAhead(opensNext), {
      initialProps: true,
    });
    const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    wait(FIRST_FILE_DELAY_MS - 1);
    expect(hook.result.current).toBe(false);
    wait(1);
    expect(hook.result.current).toBe(true);

    hook.rerender(false);
    expect(hook.result.current).toBe(false);
    hook.rerender(true);
    expect(hook.result.current).toBe(false);
    wait(FIRST_FILE_DELAY_MS);
    expect(hook.result.current).toBe(true);
  });
});
