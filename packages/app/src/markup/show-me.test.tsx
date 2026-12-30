/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { StreamItem } from "@/types/stream";
import { SAME_SCREEN_MESSAGE, SHOW_ME_MESSAGE, useShowMeMenuItem } from "./show-me";
import { useMarkupStore, type MarkedPhoto } from "./store";

const phone = vi.hoisted(() => ({ editor: true, client: null as unknown }));

// The photo editor is native only; this stands in for the phone's build.
vi.mock("@/composer/photo-editor/photo-editor", () => ({
  get photoEditorAvailable() {
    return phone.editor;
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => phone.client }),
}));

const serverId = "host-1";
const agentId = "agent-1";
const at = new Date("2026-12-23T00:00:00.000Z");
const asked: StreamItem = { kind: "user_message", id: "u1", text: "Build it.", timestamp: at };
const replied: StreamItem = {
  kind: "assistant_message",
  id: "a1",
  text: "The build is ready.",
  timestamp: at,
};

const sendAgentMessage = vi.fn();
const toastError = vi.fn();
const toast = { error: toastError } as unknown as ToastApi;

function wrapper({ children }: { children: ReactNode }) {
  return <ToastApiProvider api={toast}>{children}</ToastApiProvider>;
}

function openChat(status: Agent["status"], tail: StreamItem[]): void {
  const store = useSessionStore.getState();
  store.initializeSession(serverId, phone.client as DaemonClient);
  store.setAgents(serverId, new Map([[agentId, { id: agentId, serverId, status } as Agent]]));
  store.setAgentStreamState(serverId, agentId, { tail, head: [] });
}

function showMe() {
  return renderHook(() => useShowMeMenuItem({ serverId, agentId, activeTurnBehavior: "steer" }), {
    wrapper,
  }).result;
}

describe("Show me in the message box's + menu", () => {
  beforeEach(() => {
    phone.editor = true;
    phone.client = { sendAgentMessage };
    sendAgentMessage.mockReset().mockResolvedValue(undefined);
    toastError.mockReset();
  });

  afterEach(() => useSessionStore.getState().clearSession(serverId));

  it("is there once the agent has stopped on a reply", () => {
    openChat("idle", [asked, replied]);
    expect(showMe().current?.id).toBe("show-me");
  });

  it("is not there while the agent works, after your own message, or without the editor", () => {
    openChat("running", [asked, replied]);
    expect(showMe().current).toBeNull();

    openChat("idle", [replied, asked]);
    expect(showMe().current).toBeNull();

    phone.editor = false;
    openChat("idle", [asked, replied]);
    expect(showMe().current).toBeNull();
  });

  it("sends the ask at once and leaves the menu, so a second tap cannot send it twice", async () => {
    openChat("idle", [asked, replied]);
    const item = showMe();
    act(() => item.current?.onSelect());

    expect(item.current).toBeNull();
    await waitFor(() => expect(sendAgentMessage).toHaveBeenCalledTimes(1));
    expect(sendAgentMessage.mock.calls[0]?.slice(0, 2)).toEqual([agentId, SHOW_ME_MESSAGE]);
  });

  it("asks for the same screen only when you sent this chat a marked shot in the last day", async () => {
    const shotSent = (hoursAgo: number, to = agentId) => {
      const sent = { serverId, agentId: to, at: Date.now() - hoursAgo * 60 * 60 * 1000 };
      useMarkupStore.setState({ photos: { p: { sent } as MarkedPhoto } });
    };
    const askedText = async () => {
      sendAgentMessage.mockClear();
      openChat("idle", [asked, replied]);
      const item = showMe();
      act(() => item.current?.onSelect());
      await waitFor(() => expect(sendAgentMessage).toHaveBeenCalledTimes(1));
      return sendAgentMessage.mock.calls[0]?.[1];
    };

    shotSent(23);
    expect(await askedText()).toBe(`${SHOW_ME_MESSAGE} ${SAME_SCREEN_MESSAGE}`);
    shotSent(25);
    expect(await askedText()).toBe(SHOW_ME_MESSAGE);
    shotSent(1, "agent-2");
    expect(await askedText()).toBe(SHOW_ME_MESSAGE);
    useMarkupStore.setState({ photos: {} });
  });

  it("says so when the ask cannot be sent, and comes back for another try", async () => {
    sendAgentMessage.mockRejectedValue(new Error("The host said no."));
    openChat("idle", [asked, replied]);
    const item = showMe();
    act(() => item.current?.onSelect());

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(item.current?.id).toBe("show-me");
  });
});
