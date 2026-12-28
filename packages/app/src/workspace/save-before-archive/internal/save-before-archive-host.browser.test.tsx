import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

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

it("a box that fits has no fade", async () => {
  await openBox(ONE_SHORT_CHAT);
  await expect.poll(() => find("save-before-archive-save")).not.toBeNull();
  await new Promise(requestAnimationFrame);
  expect(fade()).toBeNull();
});
