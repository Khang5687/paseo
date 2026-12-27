/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { cancelOutboxMessage } from "@/composer/outbox";
import { selectReturnedEntries, useOutboxStore } from "@/composer/outbox/store";
import { useSessionStore } from "@/stores/session-store";
import type { StreamItem } from "@/types/stream";
import { useTurnRetry } from "./use-retry";

const serverId = "host";
const agentId = "agent";

const host = vi.hoisted(() => ({
  client: { isConnected: true, getLastServerInfoMessage: () => null, sendAgentMessage: vi.fn() },
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => host.client,
    getSnapshot: () => ({ client: host.client }),
    subscribe: () => () => {},
    reconnectNow: () => {},
    holdSocketsOpen: () => () => {},
  }),
}));
vi.mock("@/composer/outbox/keep-alive", () => ({
  registerSendKeepAliveTask: () => {},
  startSendKeepAlive: () => {},
  stopSendKeepAlive: () => {},
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

function openFailedChat(name: string): string {
  const timestamp = new Date(0);
  const chat: StreamItem[] = [
    { kind: "user_message", id: name, text: name, timestamp },
    {
      kind: "notification",
      id: `${name}-failure`,
      timestamp,
      level: "error",
      sourceType: "error",
      message: "failed",
    },
  ];
  const sessions = useSessionStore.getState();
  sessions.clearSession(serverId);
  sessions.initializeSession(serverId, null);
  sessions.setAgentStreamTail(serverId, new Map([[agentId, chat]]));
  return `${name}-failure`;
}

const openRetry = (failureId: string) =>
  renderHook(() => useTurnRetry({ serverId, agentId, failureId })).result;
const inBox = () =>
  selectReturnedEntries(useOutboxStore.getState(), { serverId, agentId }).map(({ text }) => text);

beforeEach(() => {
  useOutboxStore.setState({ entries: {}, waiting: {}, unanswered: {} });
  host.client.isConnected = true;
});

it("a second try he takes back is in the box only, also after he left the chat", async () => {
  const failureId = openFailedChat("waits");
  const result = openRetry(failureId);
  expect(result.current.retry).not.toBeNull();
  host.client.isConnected = false;
  await act(async () => result.current.retry?.());
  const [entry] = Object.values(useOutboxStore.getState().entries);
  act(() => cancelOutboxMessage(entry!.id));
  await vi.waitFor(() => expect(inBox()).toEqual(["waits"]));

  expect(result.current.retry).toBeNull();
  expect(openRetry(failureId).current.retry).toBeNull();
});

it("a second try the host refuses is in the box only", async () => {
  host.client.sendAgentMessage.mockRejectedValue(new Error("The disk is full"));
  const failureId = openFailedChat("refused");
  const result = openRetry(failureId);
  await act(async () => result.current.retry?.());
  await vi.waitFor(() => expect(inBox()).toEqual(["refused"]));

  expect(result.current.retry).toBeNull();
  expect(openRetry(failureId).current.retry).toBeNull();
});
