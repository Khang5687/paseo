import type { PluginHostProps, PluginNeedsYouItemProps } from "@getpaseo/plugin/client";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { QueryClient } from "@tanstack/react-query";
import React, { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Pressable, Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { pluginRegistry } from "../registry";
import type { InstalledPlugin } from "../types";
import { PluginNeedsYouCounters, PluginNeedsYouItems, usePluginNeedsYouCount } from "./index";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(() => vi.stubGlobal("React", React));

const toast = { show: vi.fn(), error: vi.fn() } as unknown as ToastApi;

/** The part of an installation that drawing an item reads. */
function installation(id: string, serverId: string) {
  return {
    id,
    serverId,
    lifetime: new AbortController(),
    locale: "en",
    i18n: new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} }),
    queryClient: new QueryClient(),
    paseo: createPaseoApi(
      new DaemonClient({
        url: "ws://127.0.0.1:1",
        clientId: `${id}-${serverId}`,
        reconnect: { enabled: false },
      }),
    ),
  };
}

const openAgent = vi.hoisted(() => vi.fn());
vi.mock("../host-navigation", () => ({
  usePluginHostNavigation: (serverId: string) => ({
    openAgent: (input: { agentId: string }) => openAgent(serverId, input.agentId),
  }),
}));

const waitingByHost: Record<string, number> = { omen: 2, mac: 1, idle: 0 };

function Item({ host, count, navigation }: PluginNeedsYouItemProps) {
  const open = useCallback(() => navigation?.openAgent({ agentId: "agent-1" }), [navigation]);
  return (
    <Pressable accessibilityLabel={`Open ${host.id}`} onPress={open}>
      <Text>{`[${host.id}:${count}]`}</Text>
    </Pressable>
  );
}

function copyOn(serverId: string, everyHost: boolean): InstalledPlugin {
  return {
    ...installation("sends", serverId),
    needsYouItems: [
      {
        id: "waiting",
        title: "Sends",
        icon: "Blocks",
        everyHost,
        useCount: ({ host }: PluginHostProps) => waitingByHost[host.id] ?? 0,
        Component: Item,
      },
    ],
  } as unknown as InstalledPlugin;
}

function Page() {
  return (
    <>
      <PluginNeedsYouCounters />
      <Text>{`total ${usePluginNeedsYouCount()}`}</Text>
      <PluginNeedsYouItems />
    </>
  );
}

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

function draw(plugins: InstalledPlugin[]) {
  vi.spyOn(pluginRegistry, "getSnapshot").mockReturnValue(plugins);
  vi.spyOn(pluginRegistry, "subscribe").mockImplementation(() => () => {});
  act(() =>
    root.render(
      <ToastApiProvider api={toast}>
        <Page />
      </ToastApiProvider>,
    ),
  );
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("plugin Needs you items on several hosts", () => {
  it("counts and draws the first host's copy only", () => {
    draw([copyOn("omen", false), copyOn("mac", false)]);
    expect(container.textContent).toBe("total 2[omen:2]");
  });

  it("counts afresh when the plugin reloads", () => {
    const copyThatCounts = (count: number) => {
      const plugin = copyOn("omen", false);
      plugin.needsYouItems![0]!.useCount = () => useState(count)[0];
      return plugin;
    };
    draw([copyThatCounts(2)]);
    expect(container.textContent).toBe("total 2[omen:2]");
    draw([copyThatCounts(7)]);
    expect(container.textContent).toBe("total 7[omen:7]");
  });

  it("counts and draws every host's copy when the item asks for it", () => {
    draw([copyOn("omen", true), copyOn("idle", true), copyOn("mac", true)]);
    expect(container.textContent).toBe("total 3[omen:2][mac:1]");

    act(() => container.querySelector<HTMLElement>('[aria-label="Open mac"]')!.click());
    expect(openAgent).toHaveBeenCalledWith("mac", "agent-1");
  });
});
