import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

// Drawn without gorhom's slide, with less room than two main agents need.
vi.mock("@gorhom/bottom-sheet", async () => {
  const { createGorhomSheetPassthrough } =
    await import("@/components/ui/isolated-bottom-sheet-modal/testing/gorhom-passthrough");
  return createGorhomSheetPassthrough(700);
});
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { useSaveBeforeArchiveAskStore, type SaveBeforeArchiveAsk } from "./ask";
import { SaveBeforeArchiveHost } from "./save-before-archive-host";

const mainAgent = (agentId: string, title: string) => ({
  agentId,
  title,
  items: [
    "Q12 which icon does the release card get?",
    "Subagent “Windows build” is still running",
    "Heartbeat: check the store review every morning",
    "Me: open the upstream PR for the sidebar order once its maintainer answers",
    "You: run C4 so the Mac app updates",
    "C5 was never run",
  ],
  handover: {
    suggest: [
      { id: "paseo", title: "Paseo manager", why: "Same project" },
      {
        id: "board",
        title: "Home board and the task cards on the Omen",
        why: "Shares words: release, card, sidebar, store, maintainer",
      },
    ],
    error: null,
  },
});

const workspace = (workspaceId: string, name: string) => ({ serverId: "host", workspaceId, name });
const TWO_MAIN_AGENTS: SaveBeforeArchiveAsk = {
  workspaces: [
    { ...workspace("releases", "releases"), chats: [mainAgent("release", "Release manager")] },
    { ...workspace("website", "website"), chats: [mainAgent("site", "Website manager")] },
  ],
  archiving: [workspace("releases", "releases"), workspace("website", "website")],
};
const shortAgent = (agentId: string, title: string) => ({
  agentId,
  title,
  items: ["Me: open the upstream PR."],
  handover: { suggest: [], error: null },
});
const TWO_SHORT_AGENTS: SaveBeforeArchiveAsk = {
  ...TWO_MAIN_AGENTS,
  workspaces: [
    { ...workspace("releases", "releases"), chats: [shortAgent("release", "Release manager")] },
    { ...workspace("website", "website"), chats: [shortAgent("site", "Website manager")] },
  ],
};
const ONE_SHORT_CHAT: SaveBeforeArchiveAsk = {
  workspaces: [
    {
      ...workspace("notes", "notes"),
      chats: [{ agentId: "notes", title: "Notes", items: ["Me: open the upstream PR."] }],
    },
  ],
  archiving: [workspace("notes", "notes")],
};

afterEach(() => {
  act(() => useSaveBeforeArchiveAskStore.getState().answer(null));
  unmountFromApp();
});

const fade = () => find("more-below-fade");

async function openBox(ask: SaveBeforeArchiveAsk) {
  await page.viewport(360, 792);
  await mountInApp(<SaveBeforeArchiveHost />);
  act(() => useSaveBeforeArchiveAskStore.getState().open(ask, () => {}));
}

function scroller(): HTMLElement {
  let element = find("archive-handover-taker-fresh")?.parentElement;
  while (element && !/auto|scroll/.test(getComputedStyle(element).overflowY))
    element = element.parentElement;
  if (!element) throw new Error("The box does not scroll");
  return element;
}

it("the box fades out at its bottom edge until you reach the end", async () => {
  await openBox(TWO_MAIN_AGENTS);
  await expect.poll(fade).not.toBeNull();

  const box = scroller();
  const end = box.scrollHeight - box.clientHeight;
  box.scrollTop = end / 2;
  await expect.poll(() => box.scrollTop).toBeCloseTo(end / 2, 0);
  expect(fade()).not.toBeNull();

  box.scrollTop = end;
  await expect.poll(fade).toBeNull();

  box.scrollTop = 0;
  await expect.poll(fade).not.toBeNull();
});

it("the box fades again after a visit to the list of other chats from its end", async () => {
  await openBox(TWO_SHORT_AGENTS);
  await expect.poll(fade).not.toBeNull();
  const box = scroller();
  box.scrollTop = box.scrollHeight;
  await expect.poll(fade).toBeNull();
  // React Native Web reports a scroll once more when it has ended, 100 ms later. That event would
  // clear the measures if the scroller were gone by then.
  await new Promise((resolve) => setTimeout(resolve, 200));

  act(() => find("archive-handover-other-release")?.click());
  await expect.poll(() => find("archive-handover-search")).not.toBeNull();
  expect(fade()).toBeNull();
  await userEvent.click(find("archive-handover-search")!);
  await userEvent.keyboard("{Escape}");

  await expect.poll(() => find("save-before-archive-save")).not.toBeNull();
  await expect.poll(fade).not.toBeNull();
});

it("a box that fits has no fade", async () => {
  await openBox(ONE_SHORT_CHAT);
  await expect.poll(() => find("save-before-archive-save")).not.toBeNull();
  await new Promise(requestAnimationFrame);
  expect(fade()).toBeNull();
});
