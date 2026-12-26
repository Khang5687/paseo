// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useInitialHistoryVisibilityReport } from "./use-initial-history-visibility-report";

type Listener = (visible: boolean) => void;

describe("useInitialHistoryVisibilityReport", () => {
  it("tells a listener that arrives after the list is visible", () => {
    // A draft's list is placed and visible before its first prompt creates the agent; the draft
    // passes no listener. The retargeted agent chat stays covered until it hears `true`.
    const agentChat = vi.fn<Listener>();
    const { rerender } = renderHook(
      ({ listener }: { listener: Listener | undefined }) =>
        useInitialHistoryVisibilityReport(true, listener),
      { initialProps: { listener: undefined as Listener | undefined } },
    );

    rerender({ listener: agentChat });

    expect(agentChat).toHaveBeenLastCalledWith(true);
  });

  it("tells a new listener when the view moves to another chat", () => {
    const first = vi.fn<Listener>();
    const second = vi.fn<Listener>();
    const { rerender } = renderHook(
      ({ listener }: { listener: Listener }) => useInitialHistoryVisibilityReport(true, listener),
      { initialProps: { listener: first } },
    );

    rerender({ listener: second });

    expect(second).toHaveBeenLastCalledWith(true);
  });

  it("reports each visibility change once to a steady listener", () => {
    const listener = vi.fn<Listener>();
    const { rerender } = renderHook(
      ({ visible }: { visible: boolean }) => useInitialHistoryVisibilityReport(visible, listener),
      { initialProps: { visible: false } },
    );

    rerender({ visible: false });
    rerender({ visible: true });

    expect(listener.mock.calls).toEqual([[false], [true]]);
  });
});
