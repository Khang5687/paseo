// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { assert as assertProperty, boolean, constantFrom, nat, property } from "fast-check";
import { expect, it } from "vitest";
import { requestLatest } from "@/navigation/open-latest";
import type { StreamItem } from "@/types/stream";
import { useReadingPlaceStore } from "./store";
import { useReadingPlace } from "./use-reading-place";

const MESSAGES = 12;
const items: StreamItem[] = Array.from({ length: MESSAGES }, (_, seq) => ({
  kind: "assistant_message",
  id: `m${seq}`,
  text: `m${seq}`,
  timestamp: new Date(0),
  timelineCursor: { epoch: "epoch", seq, anchorSeq: seq },
}));
const everyMessage = new Set(items.map((item) => item.id));

/** One chat on screen. `top` is the message at the top of the screen. */
function openChat(agentId: string) {
  const chat = { top: "end" };
  const viewport = {
    scrollToBottom: () => {
      chat.top = "end";
    },
    scrollToMessage: (id: string) => {
      chat.top = id;
      return true;
    },
    prepareForViewportChange: () => {},
    holdRow: () => {},
  };
  const followingEnd = { get: () => chat.top === "end", set: () => {}, subscribe: () => () => {} };
  const view = renderHook(
    ({ active }) =>
      useReadingPlace({
        serverId: "host",
        workspaceId: "workspace",
        agentId,
        active,
        epoch: "epoch",
        items,
        followingEnd,
        viewportRef: { current: viewport },
        shownMessageIds: everyMessage,
        revealLoadedMessage: () => true,
      }),
    { initialProps: { active: true } },
  );
  view.result.current.onShown(true);
  return { chat, ...view };
}

function open(from: "sidebar" | "card" | "notification", agentId: string) {
  if (from === "notification") requestLatest({ serverId: "host", agentId });
  if (from === "card") {
    requestLatest({ serverId: "host", workspaceId: "workspace", agentId: null });
  }
}

it("rule: a notification or a card on Needs you opens the chat at its end, the sidebar where he was reading", () => {
  assertProperty(
    property(
      nat({ max: MESSAGES - 1 }),
      constantFrom("sidebar", "card", "notification"),
      boolean(),
      (at, from, wasKept) => {
        const agentId = "agent";
        useReadingPlaceStore.setState({
          places: { [`host:${agentId}`]: { epoch: "epoch", seq: at } },
        });
        // A chat the app kept behind another one, or one it draws anew.
        if (!wasKept) open(from, agentId);
        const { chat, rerender, unmount } = openChat(agentId);
        if (wasKept) {
          rerender({ active: false });
          open(from, agentId);
          rerender({ active: true });
        }
        expect(chat.top).toBe(from === "sidebar" ? `m${at}` : "end");
        unmount();
      },
    ),
  );
});
