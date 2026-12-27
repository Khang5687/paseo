/** @vitest-environment jsdom */
import type { AgentDraft, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftStore } from "@/stores/draft-store";
import { AgentDraftSyncController, type AgentDraftSyncClient } from "./agent-draft-sync";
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
});
