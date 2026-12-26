import type { PluginComposerCardProps } from "@getpaseo/plugin/client";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { QueryClient } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { pluginRegistry } from "../registry";
import type { InstalledPlugin } from "../types";
import { PluginComposerCards } from "./index";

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

let root: Root | null = null;
let container: HTMLElement | null = null;

function plugin(
  id: string,
  serverId: string,
  Component: (props: PluginComposerCardProps) => React.ReactNode,
): InstalledPlugin {
  return {
    ...installation(id, serverId),
    composerCards: [{ id: "card", Component }],
  } as unknown as InstalledPlugin;
}

function draw(plugins: InstalledPlugin[], agentId = "agent-1") {
  vi.spyOn(pluginRegistry, "getSnapshot").mockReturnValue(plugins);
  if (!container) {
    vi.spyOn(pluginRegistry, "subscribe").mockImplementation(() => () => {});
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  }
  act(() =>
    root!.render(
      <ToastApiProvider api={toast}>
        <View testID="slot">
          <PluginComposerCards serverId="host-a" workspaceId="workspace-1" agentId={agentId} />
        </View>
      </ToastApiProvider>,
    ),
  );
  return container.querySelector<HTMLElement>('[data-testid="slot"]')!;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
});

describe("PluginComposerCards", () => {
  it("draws the cards of the chat's own host and tells each which chat it is in", () => {
    const slot = draw([
      plugin("one", "host-a", ({ agentId, workspaceId, host }) => (
        <Text>{`one:${workspaceId}:${agentId}:${host.id}`}</Text>
      )),
      plugin("elsewhere", "host-b", () => <Text>elsewhere</Text>),
    ]);
    expect(slot.textContent).toBe("one:workspace-1:agent-1:host-a");
  });

  it("takes no room when no card has anything to show", () => {
    const slot = draw([plugin("quiet", "host-a", () => null)]);
    expect(slot.getBoundingClientRect().height).toBe(0);
  });

  it("keeps the other cards when one crashes, and tries it again in the next chat", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const plugins = [
      plugin("broken", "host-a", ({ agentId }) => {
        if (agentId === "agent-1") throw new Error("boom");
        return <Text>fine now</Text>;
      }),
      plugin("healthy", "host-a", () => <Text>healthy</Text>),
    ];
    expect(draw(plugins).textContent).toBe("Plugin failed: boomhealthy");
    expect(draw(plugins, "agent-2").textContent).toBe("fine nowhealthy");
  });
});
