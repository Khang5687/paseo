// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  property,
  record,
} from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { useInitialHistoryVisibilityReport } from "./use-initial-history-visibility-report";

type Listener = (visible: boolean) => void;

const chatViews = array(
  record({ visible: boolean(), chat: constantFrom("draft", "chat A", "chat B") }),
  { minLength: 1, maxLength: 8 },
);

it("rule: a chat is uncovered as soon as its messages are on screen, however it was opened", () => {
  assertProperty(
    property(chatViews, (views) => {
      const covered = new Map([
        ["chat A", true],
        ["chat B", true],
      ]);
      const listeners = new Map(
        [...covered.keys()].map((chat) => [
          chat,
          (visible: boolean) => void covered.set(chat, !visible),
        ]),
      );
      // The view stays mounted as a draft becomes a chat, or as it moves to another chat.
      const { rerender, unmount } = renderHook(
        ({ visible, chat }: { visible: boolean; chat: string }) =>
          useInitialHistoryVisibilityReport(visible, listeners.get(chat)),
        { initialProps: views[0]! },
      );
      for (const view of views) {
        rerender(view);
        if (view.chat !== "draft") expect(covered.get(view.chat)).toBe(!view.visible);
      }
      unmount();
    }),
  );
});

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
