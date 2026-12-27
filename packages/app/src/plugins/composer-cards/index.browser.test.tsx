import type { PluginComposerCardProps } from "@getpaseo/plugin/client";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { QueryClient } from "@tanstack/react-query";
import React, { act, useEffect } from "react";
import { renderHook } from "@testing-library/react";
import { createRoot, type Root } from "react-dom/client";
import { Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page } from "vitest/browser";
import type { ToastApi } from "@/components/toast-host";
import { useIsCompactFormFactor } from "@/constants/layout";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { useReportTyping } from "@/utils/typing-in-chat";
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
    composerPillItems: [],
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

function CrashingCard({ isOpen, wantsOpen }: PluginComposerCardProps) {
  useEffect(() => wantsOpen(true), [wantsOpen]);
  if (isOpen) throw new Error("boom");
  return null;
}

async function screenOf(width: number) {
  const layout = renderHook(useIsCompactFormFactor);
  await page.viewport(width, 792);
  await expect.poll(() => layout.result.current).toBe(width < 700);
  layout.unmount();
}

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
    expect(draw(plugins).textContent).toBe("healthy");
    expect(draw(plugins, "agent-2").textContent).toBe("fine nowhealthy");
  });
});

describe("the one place for an open card", () => {
  let chats = 0;

  /** Draws its name while it is open. */
  function askingCard(name: string, asks: boolean, given: (card: PluginComposerCardProps) => void) {
    return function AskingCard(card: PluginComposerCardProps) {
      given(card);
      const { wantsOpen } = card;
      useEffect(() => wantsOpen(asks), [wantsOpen]);
      return card.isOpen ? <Text>{name}</Text> : null;
    };
  }

  /** Two plugins in a chat of their own. */
  function twoCards(asks: { send: boolean; post: boolean }) {
    const props: Record<string, PluginComposerCardProps> = {};
    const plugins = (["send", "post"] as const).map((name) =>
      plugin(
        name,
        "host-a",
        askingCard(name, asks[name], (card) => void (props[name] = card)),
      ),
    );
    chats += 1;
    const chat = `one-place-${chats}`;
    return {
      shown: (installed = plugins) => draw(installed, chat).textContent,
      plugins,
      chat,
      tell: (name: "send" | "post", what: (card: PluginComposerCardProps) => void) =>
        act(() => what(props[name]!)),
    };
  }

  it("opens the first card that asked, and the next one when it closes", () => {
    const { shown, tell } = twoCards({ send: true, post: true });
    expect(shown()).toBe("send");
    tell("post", (card) => card.wantsOpen(true));
    expect(shown()).toBe("send");
    tell("send", (card) => card.close());
    expect(shown()).toBe("post");
    tell("post", (card) => card.close());
    expect(shown()).toBe("");
  });

  it("leaves an open card open until it closes itself, and gives his tap the place at once", () => {
    const { shown, tell } = twoCards({ send: true, post: false });
    expect(shown()).toBe("send");
    tell("send", (card) => card.wantsOpen(false));
    expect(shown()).toBe("send");
    tell("post", (card) => card.open());
    expect(shown()).toBe("post");
    // The send card took its ask back, so nothing comes up in this place.
    tell("post", (card) => card.close());
    expect(shown()).toBe("");
  });

  it("leaves the place empty when he folds a card, until another one asks anew", () => {
    const { shown, tell } = twoCards({ send: true, post: true });
    expect(shown()).toBe("send");
    tell("send", (card) => card.fold());
    expect(shown()).toBe("");
    tell("post", (card) => card.wantsOpen(true));
    expect(shown()).toBe("");
    tell("post", (card) => {
      card.wantsOpen(false);
      card.wantsOpen(true);
    });
    expect(shown()).toBe("post");
  });

  it("shows the card he opened when he comes back to the chat", () => {
    const { shown, tell, plugins, chat } = twoCards({ send: true, post: true });
    expect(shown()).toBe("send");
    tell("post", (card) => card.open());
    expect(draw(plugins, `${chat}-other`).textContent).toBe("send");
    expect(shown()).toBe("post");
  });

  it("gives the place on when the open card crashes", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { shown, plugins } = twoCards({ send: true, post: true });
    expect(shown([plugin("send", "host-a", CrashingCard), plugins[1]!])).toBe("post");
  });

  it("leaves the card he opened alone when a crashed card is asked to open", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { shown, tell, plugins } = twoCards({ send: false, post: false });
    let openCrashed = () => {};
    const crashing = plugin("send", "host-a", ({ open }) => {
      openCrashed = open;
      throw new Error("boom");
    });
    const installed = [crashing, plugins[1]!];
    shown(installed);
    tell("post", (card) => card.open());
    act(() => openCrashed());
    expect(shown(installed)).toBe("post");
  });

  /** The two cards, whose plugins have a pill that asks him, and the cursor in or out of the box. */
  function whileTyping(asks: { send: boolean; post: boolean }, hasPill = true) {
    const cards = twoCards(asks);
    const pills = hasPill ? [{ id: "pill", asksUser: true }] : [];
    const plugins = cards.plugins.map((one) => ({ ...one, composerPillItems: pills }));
    const box = renderHook(() =>
      useReportTyping({ serverId: "host-a", agentId: cards.chat, field: "messageBox" }),
    );
    const typing = (isTyping: boolean) => act(() => box.result.current(isTyping));
    onTestFinished(() => box.unmount());
    typing(true);
    return {
      ...cards,
      typing,
      shown: () => cards.shown(plugins as unknown as InstalledPlugin[]),
    };
  }

  it("on a phone keeps a card that asks as its pill until the keyboard goes down while he types", async () => {
    await screenOf(360);
    const { shown, typing } = whileTyping({ send: true, post: true });
    expect(shown()).toBe("");
    typing(false);
    expect(shown()).toBe("send");
    // It stays when he goes on typing.
    typing(true);
    expect(shown()).toBe("send");
  });

  it("on a phone opens the card he taps at once, and keeps the next one back while he types", async () => {
    await screenOf(360);
    const { shown, tell, typing } = whileTyping({ send: true, post: true });
    expect(shown()).toBe("");
    tell("send", (card) => card.open());
    expect(shown()).toBe("send");
    tell("send", (card) => card.close());
    expect(shown()).toBe("");
    typing(false);
    expect(shown()).toBe("post");
  });

  it("on a phone forgets a card that no longer asks while he types", async () => {
    await screenOf(360);
    const { shown, tell, typing } = whileTyping({ send: true, post: false });
    expect(shown()).toBe("");
    tell("send", (card) => card.wantsOpen(false));
    typing(false);
    expect(shown()).toBe("");
  });

  it("on a phone opens a card whose plugin has no pill for it, which would be out of sight while he types", async () => {
    await screenOf(360);
    expect(whileTyping({ send: true, post: false }, false).shown()).toBe("send");
  });

  it("opens a card while he types on a wide window, where there is room", async () => {
    await screenOf(1280);
    expect(whileTyping({ send: true, post: false }).shown()).toBe("send");
  });

  it("gives the place on when the plugin of the open card is gone", () => {
    const { shown, plugins } = twoCards({ send: true, post: true });
    expect(shown()).toBe("send");
    expect(shown([plugins[1]!])).toBe("post");
  });
});
