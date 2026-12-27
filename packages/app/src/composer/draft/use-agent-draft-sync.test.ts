/** @vitest-environment jsdom */
import type { AgentDraft, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftStore } from "@/stores/draft-store";
import {
  AgentDraftSyncController,
  createDraftBase,
  type AgentDraftSyncClient,
  type DraftBase,
} from "./agent-draft-sync";
import { createDraftStoreLocal } from "./use-agent-draft-sync";

vi.hoisted(() => {
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  },
}));

vi.mock("@/attachments/service", () => ({
  garbageCollectAttachments: async () => undefined,
}));

vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => null }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => false }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => true }));

const AGENT_ID = "agent-1";
const DRAFT_KEY = "draft-1";

describe("agent draft sync over the draft store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps words typed in the same frame as another device's draft arrives", async () => {
    let receive: ((message: SessionOutboundMessage) => void) | null = null;
    const pushed: string[] = [];
    const client: AgentDraftSyncClient = {
      observeAgentDraft: () => ({
        subscribe: (observer) => {
          receive = observer.update;
          observer.snapshot({ state: { draft: null, history: [] } });
          return () => undefined;
        },
        release: async () => undefined,
      }),
      setAgentDraft: async ({ text, attachments, updatedAt }) => {
        pushed.push(text);
        const draft: AgentDraft = { text, attachments, revision: 2, updatedAt, updatedBy: "mac" };
        return { accepted: true, state: { draft, history: [] } };
      },
      restoreAgentDraft: async () => ({ state: null }),
      getAgentDraftUpload: async () => ({ data: "" }),
      uploadFile: async () => ({ file: null, error: "unused" }),
    };
    const shown: string[] = [];
    const controller = new AgentDraftSyncController({
      agentId: AGENT_ID,
      client,
      local: createDraftStoreLocal(DRAFT_KEY, (text) => shown.push(text)),
      media: {
        readImageBytes: async () => new Uint8Array(),
        saveImage: async () => {
          throw new Error("unused");
        },
      },
      onHistory: () => undefined,
    });
    controller.start();

    useDraftStore.getState().stageDraftText({ draftKey: DRAFT_KEY, text: "Run this one now." });
    receive!({
      type: "agent.draft.update",
      payload: {
        agentId: AGENT_ID,
        draft: {
          text: "Typed on the phone.",
          attachments: [],
          revision: 1,
          updatedAt: Date.now(),
          updatedBy: "phone",
        },
      },
    } as SessionOutboundMessage);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(shown).toEqual([]);
    expect(pushed).toEqual(["Run this one now."]);
    expect(useDraftStore.getState().getDraftInput(DRAFT_KEY)?.text).toBe("Run this one now.");
    controller.stop();
  });

  it("keeps words another device typed while a send of ten minutes ran", async () => {
    let daemon: AgentDraft | null = null;
    const write = (text: string, updatedAt: number, updatedBy: string): AgentDraft => {
      daemon = {
        text,
        attachments: [],
        revision: (daemon?.revision ?? 0) + 1,
        updatedAt,
        updatedBy,
      };
      return daemon;
    };
    const client: AgentDraftSyncClient = {
      observeAgentDraft: () => ({
        subscribe: (observer) => {
          observer.snapshot({ state: { draft: daemon, history: [] } });
          return () => undefined;
        },
        release: async () => undefined,
      }),
      // As `applyDraftSet` on the host: a writer that missed the newest draft wins only if newer.
      setAgentDraft: async ({ text, updatedAt, baseRevision }) => {
        const isOlder =
          daemon !== null && baseRevision !== daemon.revision && updatedAt < daemon.updatedAt;
        if (!isOlder) write(text, updatedAt, "mac");
        return { accepted: !isOlder, state: { draft: daemon, history: [] } };
      },
      restoreAgentDraft: async () => ({ state: null }),
      getAgentDraftUpload: async () => ({ data: "" }),
      uploadFile: async () => ({ file: null, error: "unused" }),
    };
    const draftKey = "draft-long-send";
    const controller = new AgentDraftSyncController({
      agentId: AGENT_ID,
      client,
      local: createDraftStoreLocal(draftKey, () => undefined),
      media: {
        readImageBytes: async () => new Uint8Array(),
        saveImage: async () => {
          throw new Error("unused");
        },
      },
      onHistory: () => undefined,
    });
    controller.start();

    useDraftStore.getState().editDraftText({ draftKey, text: "Sent from the Mac." });
    await vi.advanceTimersByTimeAsync(1_000);
    useDraftStore.getState().editDraftText({ draftKey, text: "" });
    await vi.advanceTimersByTimeAsync(1_000);
    // The phone writes, and the Mac does not hear of it.
    write("Typed on the phone.", Date.now(), "phone");
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    useDraftStore.getState().clearDraftInput({ draftKey, lifecycle: "sent" });
    await vi.advanceTimersByTimeAsync(10_000);

    expect((daemon as AgentDraft | null)?.text).toBe("Typed on the phone.");
    expect(useDraftStore.getState().getDraftInput(draftKey)?.text).toBe("Typed on the phone.");
    controller.stop();
  });

  it("keeps sent words out of the box when the host never heard that it was emptied", async () => {
    let daemon: AgentDraft | null = null;
    let isOffline = false;
    const client: AgentDraftSyncClient = {
      observeAgentDraft: () => ({
        subscribe: (observer) => {
          observer.snapshot({ state: { draft: daemon, history: [] } });
          return () => undefined;
        },
        release: async () => undefined,
      }),
      setAgentDraft: async ({ text, attachments, updatedAt }) => {
        if (isOffline) throw new DaemonConnectionError("Transport not connected");
        daemon = {
          text,
          attachments,
          revision: (daemon?.revision ?? 0) + 1,
          updatedAt,
          updatedBy: "mac",
        };
        return { accepted: true, state: { draft: daemon, history: [] } };
      },
      restoreAgentDraft: async () => ({ state: null }),
      getAgentDraftUpload: async () => ({ data: "" }),
      uploadFile: async () => ({ file: null, error: "unused" }),
    };
    const draftKey = "draft-offline-send";
    const openChat = (memory?: DraftBase) => {
      const local = createDraftStoreLocal(draftKey, () => undefined);
      const controller = new AgentDraftSyncController({
        agentId: AGENT_ID,
        client,
        local: memory ? { ...local, base: memory } : local,
        media: {
          readImageBytes: async () => new Uint8Array(),
          saveImage: async () => {
            throw new Error("unused");
          },
        },
        onHistory: () => undefined,
      });
      controller.start();
      return controller;
    };
    const chat = openChat();
    useDraftStore.getState().editDraftText({ draftKey, text: "Sent from the train." });
    await vi.advanceTimersByTimeAsync(1_000);

    isOffline = true;
    useDraftStore.getState().editDraftText({ draftKey, text: "" });
    useDraftStore.getState().clearDraftInput({ draftKey, lifecycle: "sent" });
    await vi.advanceTimersByTimeAsync(1_000);
    chat.stop();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    // Any later change to a draft runs the clean-up.
    useDraftStore.getState().saveDraftInput({
      draftKey: "another-chat",
      draft: { text: "x", attachments: [] },
    });
    await vi.advanceTimersByTimeAsync(1_000);

    isOffline = false;
    // As after a restart: what the sync knew of this draft is gone with the app.
    const reopened = openChat(createDraftBase());
    await vi.advanceTimersByTimeAsync(10_000);

    expect(useDraftStore.getState().getDraftInput(draftKey)).toBeUndefined();
    expect((daemon as AgentDraft | null)?.text).toBe("");
    reopened.stop();
  });
});
