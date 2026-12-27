import { act, useState } from "react";
import { array, assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { useCompactSidebarBackHandler } from "@/components/left-sidebar";
import { usePanelStore } from "@/stores/panel-store";
import { mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts } from "@/test/seed-hosts";
import { useSettingsContentPresented } from ".";
import type * as ContentPresentation from "./content-presentation";

// Only a phone app has the system's Back. The tests run in a browser, so they put the guard on.
vi.mock("./content-presentation", async (importActual) => {
  const actual = await importActual<typeof ContentPresentation>();
  return {
    ...actual,
    attachSettingsRootBackGuard: (
      input: Parameters<typeof actual.attachSettingsRootBackGuard>[0],
    ) => actual.attachSettingsRootBackGuard({ ...input, isWebPlatform: false }),
  };
});

type RemoveListener = (event: {
  data: { action: { type: string } };
  preventDefault: () => void;
}) => void;

const sidebarBack = new Set<() => boolean>();
const beforeRemove = new Set<RemoveListener>();
const backPressSource = {
  subscribe(handler: () => boolean) {
    sidebarBack.add(handler);
    return () => sidebarBack.delete(handler);
  },
};
const navigation = {
  isFocused: () => true,
  addListener: (event: string, listener: RemoveListener) => {
    if (event !== "beforeRemove") return () => {};
    beforeRemove.add(listener);
    return () => beforeRemove.delete(listener);
  },
};
function closeSidebar(): void {
  usePanelStore.getState().showMobileAgent();
}
function openSidebar(): void {
  usePanelStore.getState().showMobileAgentList();
}

type Screen = "chat" | "settings" | "left the app";
let screen: Screen = "chat";

function Settings() {
  useSettingsContentPresented(true);
  return null;
}

function Phone({ showsSettings }: { showsSettings: boolean }) {
  useCompactSidebarBackHandler({ enabled: true, closeSidebar, backPressSource });
  return showsSettings ? <Settings /> : null;
}

let show: (next: Screen) => void = () => {};

async function openPhone(): Promise<void> {
  act(closeSidebar);
  const shown = { rerender: (_settings: boolean) => {} };
  function Root() {
    const [showsSettings, setShowsSettings] = useState(false);
    shown.rerender = setShowsSettings;
    return <Phone showsSettings={showsSettings} />;
  }
  await mountInApp(<Root />, { navigation });
  screen = "chat";
  show = (next) => {
    screen = next;
    act(() => shown.rerender(next === "settings"));
  };
}

const isSidebarOpen = () => usePanelStore.getState().mobilePanel.target === "agent-list";

/** What the phone does with Back: the sidebar may take it, then the screen on top may refuse. */
function pressBack(): void {
  let taken = false;
  act(() => {
    taken = [...sidebarBack].toReversed().some((handler) => handler());
  });
  if (taken) return;
  if (screen === "chat") {
    show("left the app");
    return;
  }
  let refused = false;
  act(() => {
    for (const listener of beforeRemove) {
      listener({
        data: { action: { type: "GO_BACK" } },
        preventDefault: () => {
          refused = true;
        },
      });
    }
  });
  if (!refused) show("chat");
}

const DO = {
  "opens Settings": () => {
    act(closeSidebar);
    show("settings");
  },
  "opens the sidebar": () => act(openSidebar),
  "swipes the sidebar away": () => act(closeSidebar),
  "presses Back": pressBack,
} as const;

beforeEach(async () => {
  await page.viewport(390, 844);
  seedHosts([{ serverId: "srv-back", label: "omen", online: null }]);
});
afterEach(() => {
  unmountFromApp();
  seedHosts([]);
});

/** Back closes a sidebar he opened himself and nothing more; one that Back opened goes with it. */
function expectBackToFollow(sidebar: "opened by Back" | "opened by him" | "closed"): void {
  const from = screen;
  pressBack();
  if (sidebar === "opened by him") expect([screen, isSidebarOpen()]).toEqual([from, false]);
  if (sidebar === "opened by Back") expect([screen, isSidebarOpen()]).toEqual(["chat", false]);
}

it("rule: wherever he is, a few presses of Back leave Settings and then the app", async () => {
  await assertProperty(
    asyncProperty(
      array(constantFrom(...(Object.keys(DO) as (keyof typeof DO)[])), { maxLength: 10 }),
      async (steps) => {
        await openPhone();
        let sidebar: "opened by Back" | "opened by him" | "closed" = "closed";
        for (const step of steps) {
          if (screen === "left the app") break;
          const wasClosed = sidebar === "closed";
          if (step === "presses Back") expectBackToFollow(sidebar);
          else DO[step]();
          if (!isSidebarOpen()) sidebar = "closed";
          else if (wasClosed)
            sidebar = step === "presses Back" ? "opened by Back" : "opened by him";
        }
        for (const press of Array(4).fill(pressBack)) if (screen !== "left the app") press();
        expect(screen).toBe("left the app");
      },
    ),
    { numRuns: 100 },
  );
}, 60_000);

it("opens the sidebar on the first Back from Settings and leaves on the second", async () => {
  await openPhone();
  DO["opens Settings"]();

  pressBack();
  expect([screen, isSidebarOpen()]).toEqual(["settings", true]);
  pressBack();
  expect([screen, isSidebarOpen()]).toEqual(["chat", false]);

  // The next visit starts over.
  DO["opens Settings"]();
  pressBack();
  expect([screen, isSidebarOpen()]).toEqual(["settings", true]);
});
