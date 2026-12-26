import type { PluginHostProps } from "@getpaseo/plugin/client";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { QueryClient } from "@tanstack/react-query";
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { NeedsYouScreen } from "@/needs-you/needs-you-screen";
import { pluginScreensHostKey, rememberPluginContributionHost } from "../contribution-host";
import { usePluginNeedsYouCount } from "../needs-you-items";
import { pluginRegistry } from "../registry";
import type { InstalledPlugin } from "../types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const push = vi.hoisted(() => vi.fn());
vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  router: { push },
}));
vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/needs-you/watch-column", () => ({ WatchColumnShowButton: () => null }));
vi.mock("@/needs-you/use-needs-you", () => {
  const none: never[] = [];
  return {
    useAnswerableChats: () => none,
    useOwnerTodos: () => none,
    useHeldQuestionChats: () => none,
  };
});
vi.mock("@/needs-you/chat-cards", () => ({
  ChatListNotice: ({ empty }: { empty: boolean }) => (empty ? "[nothing waits]" : "[waiting]"),
  NeedsYouFooter: () => null,
  NeedsYouChatSection: () => null,
}));

const toast = { show: vi.fn(), error: vi.fn() } as unknown as ToastApi;

const notes: Record<string, string | null> = { omen: "2 scheduled", mac: null };
const useNote = vi.fn(({ host }: PluginHostProps) => {
  if (host.id === "broken") throw new Error("no note");
  return notes[host.id];
});

function copyOn(
  serverId: string,
  everyHost: boolean,
  screens = ["sends"],
  hook: (props: PluginHostProps) => string | null = useNote,
): InstalledPlugin {
  return {
    id: "sends",
    serverId,
    lifetime: new AbortController(),
    locale: "en",
    i18n: new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} }),
    queryClient: new QueryClient(),
    paseo: createPaseoApi(
      new DaemonClient({
        url: "ws://127.0.0.1:1",
        clientId: serverId,
        reconnect: { enabled: false },
      }),
    ),
    surfaces: screens.map((id) => ({ id })),
    needsYouLinks: [
      { id: "sends", title: "Sends", icon: "Send", screenId: "sends", everyHost, useNote: hook },
    ],
  } as unknown as InstalledPlugin;
}

function Count() {
  return <i>{usePluginNeedsYouCount()}</i>;
}

let root: Root;
let container: HTMLElement;

function draw(plugins: InstalledPlugin[]) {
  vi.spyOn(pluginRegistry, "getSnapshot").mockReturnValue(plugins);
  vi.spyOn(pluginRegistry, "subscribe").mockImplementation(() => () => {});
  act(() =>
    root.render(
      <ToastApiProvider api={toast}>
        <NeedsYouScreen />
        <Count />
      </ToastApiProvider>,
    ),
  );
  const rows = [...container.querySelectorAll('[role="button"], button')];
  return { page: container.textContent, rows: rows.map((row) => row.textContent) };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("plugin rows at the top of Needs you", () => {
  it("shows above the empty page, which stays empty and counts nothing", () => {
    expect(draw([copyOn("omen", false), copyOn("mac", false)])).toEqual({
      page: "Sends · 2 scheduled[nothing waits]0",
      rows: ["Sends · 2 scheduled"],
    });
  });

  it("shows one row per host, named, and opens the screen on that row's host", () => {
    expect(draw([copyOn("omen", true), copyOn("mac", true), copyOn("broken", true)]).rows).toEqual([
      "Sends · 2 scheduledomen",
      "Sendsmac",
      "Sendsbroken",
    ]);
    act(() => {
      container
        .querySelector<HTMLElement>('[data-testid="needs-you-link-sends-sends-mac"]')!
        .click();
    });
    expect(push).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(push.mock.calls[0])).toContain("mac");
  });

  it("starts the note of a reloaded plugin afresh", () => {
    const useOld = () => useState("old words")[0];
    const useNew = () => useState("new words")[0];
    draw([copyOn("omen", true, ["sends"], useOld)]);
    expect(draw([copyOn("omen", true, ["sends"], useNew)]).rows).toEqual(["Sends · new words"]);
  });

  it("keeps its one row on the host the plugin's screens last showed", () => {
    rememberPluginContributionHost(pluginScreensHostKey("sends"), "mac");
    expect(draw([copyOn("omen", false), copyOn("mac", false)]).rows).toEqual(["Sends"]);
    act(() => container.querySelector("button")!.click());
    expect(JSON.stringify(push.mock.lastCall)).toContain("mac");
  });

  it("names no host when only one has it, and leaves the row out without the screen", () => {
    expect(draw([copyOn("omen", true), copyOn("mac", true, [])]).rows).toEqual([
      "Sends · 2 scheduled",
    ]);
  });
});
