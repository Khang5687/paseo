/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckoutDiffSnapshot } from "./diff-snapshot";
import { FIRST_ASK_MS, NEXT_ASK_MS, useFirstFileAhead } from "./first-file-ahead";

const queryKey = ["checkoutDiff", "server-1", "/repo"];
const firstFileOnly: CheckoutDiffSnapshot = {
  requestId: "diff:1:loading",
  cwd: "/repo",
  files: [],
  entries: [],
  error: null,
};
const wholeDiff: CheckoutDiffSnapshot = {
  requestId: "diff:1:ready",
  cwd: "/repo",
  files: [],
  error: null,
};

describe("useFirstFileAhead", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function mount(changes: string | null) {
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const hook = renderHook((props) => useFirstFileAhead({ ...props, queryKey }), {
      wrapper,
      initialProps: { changes },
    });
    return {
      queryClient,
      isAsking: () => hook.result.current,
      setChanges: (next: string | null) => hook.rerender({ changes: next }),
      wait: (ms: number) => act(() => vi.advanceTimersByTime(ms)),
    };
  }

  it("asks once the chat has been open for a moment", () => {
    const panel = mount("3:1");
    panel.wait(FIRST_ASK_MS - 1);
    expect(panel.isAsking()).toBe(false);
    panel.wait(1);
    expect(panel.isAsking()).toBe(true);
  });

  it("drops the first file when the files change, and asks again once they are quiet", () => {
    const panel = mount("3:1");
    panel.wait(FIRST_ASK_MS);
    panel.queryClient.setQueryData(queryKey, firstFileOnly);

    panel.setChanges("4:1");
    expect(panel.isAsking()).toBe(false);
    expect(panel.queryClient.getQueryData(queryKey)).toBeUndefined();

    panel.wait(NEXT_ASK_MS - 1);
    panel.setChanges("5:1");
    panel.wait(NEXT_ASK_MS - 1);
    expect(panel.isAsking()).toBe(false);
    panel.wait(1);
    expect(panel.isAsking()).toBe(true);
  });

  it("leaves a whole diff from an earlier visit alone", () => {
    const panel = mount(null);
    panel.queryClient.setQueryData(queryKey, wholeDiff);
    panel.setChanges("3:1");
    panel.wait(FIRST_ASK_MS + NEXT_ASK_MS);
    expect(panel.isAsking()).toBe(false);
    expect(panel.queryClient.getQueryData(queryKey)).toBe(wholeDiff);
  });

  it("never asks when nothing changed or another panel opens next", () => {
    const panel = mount(null);
    panel.wait(FIRST_ASK_MS + NEXT_ASK_MS);
    expect(panel.isAsking()).toBe(false);
  });
});
