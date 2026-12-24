/**
 * @vitest-environment jsdom
 */
import {
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  oneof,
  string,
} from "fast-check";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useSessionStore } from "@/stores/session-store";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AttachmentMetadata } from "@/attachments/types";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import { wrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import { useDraftAgentCreateFlow, type DraftCreateAttempt } from "./create-flow";

it("rule: the first message I dictate in a new chat reaches the agent marked as spoken, a typed one does not, and I see my own words", async () => {
  const words = oneof(
    constantFrom("build this", " mở fedex\nand the logs ", "a < b & c", "🙂"),
    string({ minLength: 1 }).filter((text) => text.trim() !== ""),
  );
  let drafts = 0;
  await assertProperty(
    asyncProperty(words, boolean(), async (text, spoken) => {
      const createRequest = vi.fn(async (_ctx: { attempt: DraftCreateAttempt; text: string }) => ({
        agentId: "agent-1",
        result: { id: "agent-1" },
      }));
      const draftId = `draft-rule-${++drafts}`;
      const { result, unmount } = renderHook(() =>
        useDraftAgentCreateFlow({
          draftId,
          getPendingServerId: () => "server-1",
          buildDraftAgent: (attempt) => ({ text: attempt.text }),
          createRequest,
          onCreateSuccess: () => undefined,
        }),
      );
      try {
        await act(async () => {
          await result.current.handleCreateFromInput({
            text,
            attachments: [],
            cwd: "/repo",
            spoken,
          });
        });
        const mine = text.trim();
        expect(createRequest).toHaveBeenCalledTimes(1);
        expect(createRequest.mock.calls[0][0].text).toBe(
          spoken ? wrapSpokenInput(mine, "dictation") : mine,
        );
        expect(result.current.draftAgent).toEqual({ text: mine });
      } finally {
        unmount();
      }
    }),
  );
}, 60_000);

describe("useDraftAgentCreateFlow", () => {
  beforeEach(() => {
    useCreateFlowStore.setState({ pendingByDraftId: {} });
  });

  it("renders a prepared new-workspace submission before continuing it", async () => {
    const image: AttachmentMetadata = {
      id: "image-1",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "image-key",
      createdAt: 123,
    };
    const attachment = {
      type: "review",
      cwd: "/repo",
      summary: "Review",
    } as unknown as AgentAttachment;
    const attempt: DraftCreateAttempt = {
      clientMessageId: "msg-prepared",
      text: "build this",
      timestamp: new Date("2026-05-25T00:00:00.000Z"),
      images: [image],
      attachments: [attachment],
    };
    const createRequest = vi.fn(
      async (ctx: {
        attempt: DraftCreateAttempt;
        text: string;
        images?: AttachmentMetadata[];
        attachments?: AgentAttachment[];
        cwd: string;
      }) => ({
        agentId: "agent-1",
        result: { id: "agent-1", ctx },
      }),
    );
    const onCreateSuccess = vi.fn();

    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-1",
        getPendingServerId: () => "server-1",
        initialAttempt: attempt,
        buildDraftAgent: (currentAttempt) => ({ currentAttempt }),
        createRequest,
        onCreateSuccess,
      }),
    );

    expect(result.current.isSubmitting).toBe(true);
    expect(result.current.draftAgent).toEqual({ currentAttempt: attempt });
    expect(createRequest).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.continueCreateFromAttempt({ attempt, cwd: "/repo" });
    });

    expect(createRequest).toHaveBeenCalledTimes(1);
    expect(createRequest).toHaveBeenCalledWith({
      attempt,
      text: "build this",
      images: [image],
      attachments: [attachment],
      cwd: "/repo",
    });
    expect(onCreateSuccess).toHaveBeenCalledTimes(1);
  });

  it("sends a dictated first message to the agent in the spoken-input tag", async () => {
    const createRequest = vi.fn(async (_ctx: { attempt: DraftCreateAttempt; text: string }) => ({
      agentId: "agent-1",
      result: { id: "agent-1" },
    }));
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-dictated",
        getPendingServerId: () => "server-1",
        buildDraftAgent: (attempt) => ({ text: attempt.text }),
        createRequest,
        onCreateSuccess: () => undefined,
      }),
    );

    await act(async () => {
      await result.current.handleCreateFromInput({
        text: " build this ",
        attachments: [],
        cwd: "/repo",
        spoken: true,
      });
    });

    expect(createRequest).toHaveBeenCalledTimes(1);
    const ctx = createRequest.mock.calls[0][0];
    expect(ctx.text).toBe(wrapSpokenInput("build this", "dictation"));
    // The chat shows the words; only the agent's copy carries the tag.
    expect(ctx.attempt.text).toBe("build this");
    expect(result.current.draftAgent).toEqual({ text: "build this" });
  });

  it("keeps the submitted preview when the pending provider selection disappears", () => {
    const attempt: DraftCreateAttempt = {
      clientMessageId: "msg-provider-handoff",
      text: "build this",
      timestamp: new Date("2026-05-25T00:00:00.000Z"),
    };
    const { result, rerender } = renderHook(
      ({ provider }: { provider: string | null }) =>
        useDraftAgentCreateFlow({
          draftId: "draft-handoff",
          getPendingServerId: () => "server-1",
          initialAttempt: attempt,
          buildDraftAgent: () => {
            if (!provider) throw new Error("Select a model");
            return { provider, model: "selected-model" };
          },
          createRequest: async () => ({ agentId: "agent-1", result: { id: "agent-1" } }),
          onCreateSuccess: () => undefined,
        }),
      { initialProps: { provider: "codex" } as { provider: string | null } },
    );
    expect(result.current.draftAgent).toEqual({ provider: "codex", model: "selected-model" });
    rerender({ provider: null });
    expect(result.current.isSubmitting).toBe(true);
    expect(result.current.draftAgent).toEqual({ provider: "codex", model: "selected-model" });
  });

  it("shows an invalid prepared selection as a form error instead of throwing in render", () => {
    const createRequest = vi.fn(async () => ({ agentId: "agent-1", result: { id: "agent-1" } }));
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-invalid",
        getPendingServerId: () => "server-1",
        initialAttempt: {
          clientMessageId: "msg-invalid",
          text: "build this",
          timestamp: new Date(0),
        },
        buildDraftAgent: () => {
          throw new Error("Select a model");
        },
        createRequest,
        onCreateSuccess: () => undefined,
      }),
    );
    expect(result.current.isSubmitting).toBe(false);
    expect(result.current.draftAgent).toBeNull();
    expect(result.current.formErrorMessage).toBe("Select a model");
    expect(createRequest).not.toHaveBeenCalled();
  });

  it("keeps a manual submission stable and lets a failed request retry with a new selection", async () => {
    let failRequest!: (error: Error) => void;
    const request = new Promise<never>((_resolve, reject) => {
      failRequest = reject;
    });
    let requestCount = 0;
    const { result, rerender } = renderHook(
      ({ provider }: { provider: string | null }) =>
        useDraftAgentCreateFlow({
          draftId: "draft-manual",
          getPendingServerId: () => "server-1",
          buildDraftAgent: () => {
            if (!provider) throw new Error("Select a model");
            return { provider };
          },
          createRequest: async () => {
            requestCount++;
            if (requestCount === 1) return await request;
            return { agentId: "agent-1", result: { id: "agent-1" } };
          },
          onCreateSuccess: () => undefined,
        }),
      { initialProps: { provider: "codex" } as { provider: string | null } },
    );
    let submission!: Promise<unknown>;
    const captureError = (error: unknown) => error;
    await act(async () => {
      submission = result.current
        .handleCreateFromInput({ text: "build this", attachments: [], cwd: "/repo" })
        .catch(captureError);
    });
    rerender({ provider: null });
    expect(result.current.draftAgent).toEqual({ provider: "codex" });
    await act(async () => {
      failRequest(new Error("Provider unavailable"));
      await submission;
    });
    expect(result.current.isSubmitting).toBe(false);
    expect(result.current.draftAgent).toBeNull();
    expect(result.current.formErrorMessage).toBe("Provider unavailable");
    rerender({ provider: "claude" });
    await act(async () => {
      await result.current.handleCreateFromInput({
        text: "try again",
        attachments: [],
        cwd: "/repo",
      });
    });
    expect(result.current.draftAgent).toEqual({ provider: "claude" });
    expect(result.current.formErrorMessage).toBe("");
    expect(requestCount).toBe(2);
  });

  it("dismisses a failure that reached a tab remounted during the create", async () => {
    let failRequest!: (error: Error) => void;
    const createRequest = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          failRequest = reject;
        }),
    );
    const renderFlow = (initialAttempt?: DraftCreateAttempt) =>
      renderHook(() =>
        useDraftAgentCreateFlow({
          draftId: "draft-dismiss",
          getPendingServerId: () => "server-1",
          initialAttempt,
          buildDraftAgent: () => ({}),
          createRequest,
          onCreateSuccess: () => undefined,
        }),
      );
    const submit = async (flow: ReturnType<typeof renderFlow>, text: string) => {
      let rejection!: Promise<unknown>;
      await act(async () => {
        rejection = flow.result.current
          .handleCreateFromInput({ text, attachments: [], cwd: "/repo" })
          .catch(String);
      });
      return { rejection };
    };

    const first = renderFlow();
    const original = await submit(first, "build this");
    first.unmount();
    const remounted = renderFlow({
      clientMessageId: "draft-dismiss:initial-message",
      text: "build this",
      timestamp: new Date(0),
    });
    expect(remounted.result.current.isSubmitting).toBe(true);
    await act(async () => {
      failRequest(new Error("Provider unavailable"));
      await original.rejection;
    });
    expect(remounted.result.current.formErrorMessage).toBe("Provider unavailable");

    act(() => remounted.result.current.dismissFormError());
    expect(remounted.result.current.formErrorMessage).toBe("");
    expect(remounted.result.current.isSubmitting).toBe(false);

    const retry = await submit(remounted, "try again");
    expect(createRequest).toHaveBeenCalledTimes(2);
    await act(async () => {
      failRequest(new Error("Provider still unavailable"));
      await retry.rejection;
    });
    expect(remounted.result.current.formErrorMessage).toBe("Provider still unavailable");

    await submit(remounted, "");
    expect(remounted.result.current.formErrorMessage).toBe("Initial prompt is required");
  });

  it("allows retrying an empty prompt when the draft still has context attachments", async () => {
    const attachment = {
      kind: "chat_history",
      id: "chat-history-1",
      attachment: {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: "Previous conversation",
      },
      source: {
        serverId: "server-1",
        agentId: "agent-source",
      },
    } as const;
    const createRequest = vi.fn(async () => ({
      agentId: "agent-1",
      result: { id: "agent-1" },
    }));
    const onCreateSuccess = vi.fn();
    const validateBeforeSubmit = vi.fn(() => null);

    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-1",
        getPendingServerId: () => "server-1",
        buildDraftAgent: (currentAttempt) => ({ currentAttempt }),
        createRequest,
        onCreateSuccess,
        validateBeforeSubmit,
      }),
    );

    await act(async () => {
      await result.current.handleCreateFromInput({
        text: "   ",
        attachments: [attachment],
        cwd: "/repo",
      });
    });

    expect(validateBeforeSubmit).toHaveBeenCalledWith({
      text: "",
      attachments: [attachment],
      cwd: "/repo",
    });
    expect(createRequest).toHaveBeenCalledWith({
      attempt: expect.objectContaining({
        text: "",
        attachments: [attachment.attachment],
      }),
      text: "",
      attachments: [attachment.attachment],
      cwd: "/repo",
    });
    expect(onCreateSuccess).toHaveBeenCalledTimes(1);
  });

  it("leaves no empty user message in a chat made without a first message", async () => {
    const serverId = "server-empty-first-message";
    useSessionStore.getState().initializeSession(serverId, {} as DaemonClient, 1);
    const attempt: DraftCreateAttempt = {
      clientMessageId: "msg-empty",
      text: "",
      timestamp: new Date("2026-12-15T00:00:00.000Z"),
    };
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-empty",
        getPendingServerId: () => serverId,
        initialAttempt: attempt,
        buildDraftAgent: (currentAttempt) => ({ currentAttempt }),
        createRequest: async () => ({ agentId: "agent-empty", result: { id: "agent-empty" } }),
        onCreateSuccess: () => undefined,
      }),
    );

    await act(async () => {
      await result.current.continueCreateFromAttempt({ attempt, cwd: "/repo" });
    });

    const session = useSessionStore.getState().sessions[serverId];
    expect(session?.agentStreamTail.get("agent-empty") ?? []).toEqual([]);
    expect(session?.agentStreamHead.get("agent-empty") ?? []).toEqual([]);
  });
});
