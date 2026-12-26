import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackToBoardButton } from "@/control-board/back-to-board-button";
import { leaveBoardFor } from "@/control-board/place-store";
import { NO_VISITS, recordVisit, type VisitPlace } from "@/navigation/visit-history/model";
import { useVisitStore } from "@/navigation/visit-history/store";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { BackToNeedsYouButton } from "./back-to-needs-you";
import { useNeedsYouLeftFor } from "./open";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { phone } = vi.hoisted(() => ({
  phone: {
    opened: [] as string[],
  },
}));

vi.mock("@/navigation/workspace-route-navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/navigation/workspace-route-navigation")>()),
  navigateToRootPage: (_name: string, route: string) => phone.opened.push(route),
}));

const CHAT = { serverId: "srv", workspaceId: "ws" };
const OTHER = { serverId: "srv", workspaceId: "other" };
const NEEDS_YOU: VisitPlace = { kind: "needs-you" };
const chat = (ref: typeof CHAT): VisitPlace => ({ kind: "chat", ...ref });

let root: Root | null = null;
let container: HTMLElement;

/** The header of `CHAT` on a phone, after he went through `places`. */
function openThrough(...places: VisitPlace[]) {
  act(() => useVisitStore.setState(places.reduce(recordVisit, NO_VISITS)));
  act(() =>
    root?.render(
      <CompactViewportContext.Provider value>
        <BackToBoardButton {...CHAT} />
        <BackToNeedsYouButton {...CHAT} />
      </CompactViewportContext.Provider>,
    ),
  );
}

const shownKeys = () =>
  [...container.querySelectorAll<HTMLElement>("[data-testid]")].map((key) => key.dataset.testid);

beforeEach(() => {
  phone.opened = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
  leaveBoardFor(null);
  useNeedsYouLeftFor.setState({ leftFor: null });
});

const cardOpened = (ref: typeof CHAT) =>
  act(() => useNeedsYouLeftFor.setState({ leftFor: `${ref.serverId}:${ref.workspaceId}` }));

it("goes back to Needs you by the header's key", () => {
  cardOpened(CHAT);
  openThrough(NEEDS_YOU, chat(CHAT));
  expect(shownKeys()).toEqual(["workspace-back-to-needs-you"]);
  act(() => container.querySelector<HTMLElement>("[data-testid]")?.click());
  expect(phone.opened).toEqual(["/needs-you"]);
});

it("offers no way back in a chat that something else opened", () => {
  cardOpened(CHAT);
  openThrough(NEEDS_YOU, chat(OTHER), chat(CHAT));
  expect(shownKeys()).toEqual([]);
  openThrough(NEEDS_YOU, chat(OTHER));
  expect(shownKeys()).toEqual([]);
});

it("shows one way back when the board opened the chat earlier", () => {
  leaveBoardFor("srv:ws");
  openThrough({ kind: "board" }, chat(CHAT));
  expect(shownKeys()).toEqual(["workspace-back-to-board"]);
  cardOpened(CHAT);
  openThrough({ kind: "board" }, chat(CHAT), NEEDS_YOU, chat(CHAT));
  expect(shownKeys()).toEqual(["workspace-back-to-needs-you"]);
});
