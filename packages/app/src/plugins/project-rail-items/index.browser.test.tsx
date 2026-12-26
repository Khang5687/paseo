import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { QueryClient } from "@tanstack/react-query";
import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { pluginRegistry } from "../registry";
import type { InstalledPlugin } from "../types";
import { PluginProjectRailItems, type ProjectRailButtonProps } from "./index";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, React });

vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  usePathname: () => "/",
  useGlobalSearchParams: () => ({}),
}));

const toast = { show: vi.fn(), error: vi.fn() } as unknown as ToastApi;

function pluginWithBadge(count: number) {
  return {
    id: "tasks",
    serverId: "omen",
    lifetime: new AbortController(),
    locale: "en",
    i18n: new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} }),
    queryClient: new QueryClient(),
    paseo: createPaseoApi(
      new DaemonClient({
        url: "ws://127.0.0.1:1",
        clientId: "omen",
        reconnect: { enabled: false },
      }),
    ),
    surfaces: [{ id: "board" }],
    projectRailItems: [
      {
        id: "tasks",
        title: "Tasks",
        icon: "Blocks",
        screen: "board",
        useBadge: () => useState({ count, tone: "warning" })[0],
      },
    ],
  } as unknown as InstalledPlugin;
}

function Button({ label, badge }: ProjectRailButtonProps) {
  return <p>{`${label} ${JSON.stringify(badge)}`}</p>;
}

afterEach(() => vi.restoreAllMocks());

it("starts the badge of a reloaded plugin afresh", () => {
  vi.spyOn(getHostRuntimeStore(), "getSnapshot").mockReturnValue({ client: {} } as never);
  const container = document.createElement("div");
  const root = createRoot(container);
  const draw = (plugin: InstalledPlugin) => {
    vi.spyOn(pluginRegistry, "getSnapshot").mockReturnValue([plugin]);
    vi.spyOn(pluginRegistry, "subscribe").mockImplementation(() => () => {});
    act(() =>
      root.render(
        <ToastApiProvider api={toast}>
          <PluginProjectRailItems open Button={Button} />
        </ToastApiProvider>,
      ),
    );
    return container.textContent;
  };
  expect(draw(pluginWithBadge(2))).toContain("2");
  expect(draw(pluginWithBadge(7))).toContain("7");
  act(() => root.unmount());
});
