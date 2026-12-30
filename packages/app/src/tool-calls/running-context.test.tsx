/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProviderSubagentDescriptorPayload } from "@getpaseo/protocol/messages";
import { useSessionStore } from "@/stores/session-store";
import { useProviderSubagentStore } from "@/subagents/provider-store";
import { createTestIdleAgent } from "@/test/agent";
import { ChatWorksScope, useIsReallyRunning } from "./running-context";

const HOST = "host-a";
const CHAT = "chat-1";
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

function Call({ saysRunning }: { saysRunning: boolean }) {
  return useIsReallyRunning(saysRunning) ? "moves" : "still";
}

function show(input: { isTurnActive: boolean; saysRunning?: boolean }): string | null {
  act(() =>
    root.render(
      <ChatWorksScope serverId={HOST} agentId={CHAT} isTurnActive={input.isTurnActive}>
        <Call saysRunning={input.saysRunning ?? true} />
      </ChatWorksScope>,
    ),
  );
  return container.textContent;
}

function setBackgroundWork(count: number): void {
  const idle = createTestIdleAgent({ id: CHAT, serverId: HOST, workspaceId: "w", title: "Chat" });
  const agents = new Map([[CHAT, { ...idle, backgroundWork: { count } }]]);
  act(() => useSessionStore.getState().setAgents(HOST, agents));
}

function setSubagent(status: ProviderSubagentDescriptorPayload["status"]): void {
  const subagent: ProviderSubagentDescriptorPayload = {
    id: "child-1",
    parentAgentId: CHAT,
    provider: "codex",
    title: null,
    description: null,
    status,
    createdAt: "2026-04-20T00:00:00.000Z",
    updatedAt: "2026-04-20T00:00:00.000Z",
    toolCallId: "call-1",
  };
  act(() => useProviderSubagentStore.getState().replaceList(HOST, CHAT, [subagent]));
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useSessionStore.getState().initializeSession(HOST, null, 0);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  useSessionStore.getState().clearSession(HOST);
  useProviderSubagentStore.getState().replaceList(HOST, CHAT, []);
  vi.unstubAllGlobals();
});

it("stops an unfinished call with its turn, and never starts a finished one", () => {
  expect(show({ isTurnActive: true })).toBe("moves");
  expect(show({ isTurnActive: false })).toBe("still");
  expect(show({ isTurnActive: true, saysRunning: false })).toBe("still");
});

it("keeps a call moving while background work of its chat runs", () => {
  setBackgroundWork(1);
  expect(show({ isTurnActive: false })).toBe("moves");
  setBackgroundWork(0);
  expect(container.textContent).toBe("still");
});

it("keeps a call moving while a provider's sub-agent of its chat runs", () => {
  setSubagent("running");
  expect(show({ isTurnActive: false })).toBe("moves");
  setSubagent("completed");
  expect(container.textContent).toBe("still");
});
