import {
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  oneof,
  record,
  string,
} from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import { createLocalFileAttachmentStore } from "@/attachments/local-file-attachment-store";
import {
  garbageCollectAttachments,
  persistAttachmentFromBytes,
  readAttachmentBytes,
} from "@/attachments/service";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import { createTestAttachmentFileSystem } from "@/attachments/test-attachment-file-system";
import type { UserComposerAttachment } from "@/attachments/types";
import { submitAgentInput, SubmitErrorShownByCaller } from "./submit";
import { i18n } from "@/i18n/i18next";

function createDeferredPromise<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return {
    promise,
    resolve,
    reject,
  };
}

const lostConnections = record({
  message: oneof(
    integer({ min: 1000, max: 4999 }).map((code) => `Transport closed (code ${code})`),
    constantFrom("Connection lost", "WebSocket is not connected", ""),
    string(),
  ),
  left: constantFrom("no", "maybe"),
});

it("rule: a message a lost connection held up says so in plain words, and his words come back", async () => {
  const words = {
    no: "Not sent: the host is reconnecting. Try again in a moment.",
    maybe: i18n.t("composer.errors.sendConnectionLost"),
  };
  await assertProperty(
    asyncProperty(lostConnections, async ({ message, left }) => {
      const says: (string | null)[] = [];
      let box = "";
      const error = new DaemonConnectionError(
        message,
        "DAEMON_CONNECTION_LOST",
        left === "maybe" ? { outcome: "unknown" } : undefined,
      );
      const result = await submitAgentInput({
        message: "Fix the login",
        attachments: [],
        isAgentRunning: false,
        canSubmit: true,
        queueMessage: vi.fn(),
        submitMessage: () => Promise.reject(error),
        getDraftRevision: () => 0,
        clearDraft: vi.fn(),
        clearInput: () => {
          box = "";
        },
        returnToInput: (input) => {
          box = input.message;
        },
        setSendError: (next) => says.push(next),
        setIsProcessing: vi.fn(),
      });
      expect(result).toBe("failed");
      expect(box).toBe("Fix the login");
      expect(says.at(-1)).toBe(words[left as "no" | "maybe"]);
    }),
  );
});

describe("submitAgentInput", () => {
  it("explains an interrupted send and restores the draft", async () => {
    let draft = "hello";
    let sendError: string | null = null;
    const result = await submitAgentInput({
      message: draft,
      attachments: [],
      isAgentRunning: false,
      canSubmit: true,
      queueMessage: async () => {
        throw new Error("Expected to send directly");
      },
      submitMessage: async () => {
        throw new DaemonConnectionError("Software caused connection abort", undefined, {
          outcome: "unknown",
        });
      },
      getDraftRevision: () => 0,
      clearDraft: () => {
        draft = "";
      },
      clearInput: () => {
        draft = "";
      },
      returnToInput: ({ message }) => {
        draft = message;
      },
      setSendError: (message) => {
        sendError = message;
      },
      setIsProcessing: () => {},
    });

    expect(result).toBe("failed");
    expect(draft).toBe("hello");
    expect(sendError).toBe("Connection lost. Paseo could not confirm that your message was sent.");
  });

  it("restores the draft without copying an error the caller already shows", async () => {
    let draft = "hello";
    let sendError: string | null = "Earlier send failure";
    const result = await submitAgentInput({
      message: draft,
      attachments: [],
      isAgentRunning: false,
      canSubmit: true,
      queueMessage: vi.fn(),
      submitMessage: async () => {
        throw new SubmitErrorShownByCaller("Select a model");
      },
      getDraftRevision: () => 0,
      clearDraft: vi.fn(),
      clearInput: () => {
        draft = "";
      },
      returnToInput: ({ message }) => {
        draft = message;
      },
      setSendError: (message) => {
        sendError = message;
      },
      setIsProcessing: vi.fn(),
    });

    expect(result).toBe("failed");
    expect(draft).toBe("hello");
    expect(sendError).toBeNull();
  });

  it("clears the composer before an in-flight submit resolves", async () => {
    const deferred = createDeferredPromise<void>();
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {
      await deferred.promise;
    });
    const clearDraft = vi.fn();
    const clearInput = vi.fn();
    const returnToInput = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    const submitPromise = submitAgentInput({
      message: "  hello world  ",
      attachments: [],
      isAgentRunning: false,
      canSubmit: true,
      queueMessage,
      submitMessage,
      getDraftRevision: () => 0,
      clearDraft,
      clearInput,
      returnToInput,
      setSendError,
      setIsProcessing,
    });

    expect(queueMessage).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledWith({
      message: "hello world",
      attachments: [],
      letGo: expect.any(Function),
    });
    expect(clearInput).toHaveBeenCalledOnce();
    expect(setSendError).toHaveBeenCalledWith(null);
    expect(setIsProcessing).toHaveBeenCalledWith(true);
    expect(clearDraft).not.toHaveBeenCalled();

    deferred.resolve();

    await expect(submitPromise).resolves.toBe("submitted");
    expect(clearDraft).toHaveBeenCalledWith("sent");
  });

  it.each([
    { delivery: "send", outcome: "failed" },
    { delivery: "send", outcome: "submitted" },
    { delivery: "queue", outcome: "failed" },
    { delivery: "queue", outcome: "queued" },
  ] as const)(
    "preserves edits made while a $delivery is pending ($outcome)",
    async ({ delivery, outcome }) => {
      let revision = 0;
      let box = { message: "first message", attachments: ["first.txt"] };
      const edit = (next: typeof box) => {
        box = next;
        revision++;
      };
      const clearInput = () => edit({ message: "", attachments: [] });
      const returnToInput = vi.fn();
      const deferred = createDeferredPromise<void>();
      const result = submitAgentInput({
        ...box,
        isAgentRunning: delivery === "queue",
        canSubmit: true,
        queueMessage: () => deferred.promise,
        submitMessage: () => deferred.promise,
        clearDraft: clearInput,
        clearInput,
        returnToInput,
        getDraftRevision: () => revision,
        setSendError: vi.fn(),
        setIsProcessing: vi.fn(),
      });
      const followUp = { message: "follow-up", attachments: ["second.txt"] };
      edit(followUp);
      if (outcome === "failed") deferred.reject(new Error("offline"));
      else deferred.resolve();
      expect(await result).toBe(outcome);
      expect(box).toEqual(followUp);
      // The one that was not sent comes back too; the box decides how it joins the follow-up.
      if (outcome === "failed")
        expect(returnToInput).toHaveBeenCalledWith({
          message: "first message",
          attachments: ["first.txt"],
        });
      else expect(returnToInput).not.toHaveBeenCalled();
    },
  );

  it("preserves the composer before an in-flight submit resolves when requested", async () => {
    const deferred = createDeferredPromise<void>();
    const attachments = [{ id: "img-1" }];
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {
      await deferred.promise;
    });
    const clearDraft = vi.fn();
    const clearInput = vi.fn();
    const returnToInput = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    const submitPromise = submitAgentInput({
      message: "  keep me  ",
      attachments,
      submitBehavior: "preserve-and-lock",
      isAgentRunning: false,
      canSubmit: true,
      queueMessage,
      submitMessage,
      getDraftRevision: () => 0,
      clearDraft,
      clearInput,
      returnToInput,
      setSendError,
      setIsProcessing,
    });

    expect(queueMessage).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledWith({
      message: "keep me",
      attachments,
      letGo: expect.any(Function),
    });
    expect(clearInput).not.toHaveBeenCalled();
    expect(setSendError).toHaveBeenCalledWith(null);
    expect(setIsProcessing).toHaveBeenCalledWith(true);
    expect(clearDraft).not.toHaveBeenCalled();

    deferred.resolve();

    await expect(submitPromise).resolves.toBe("submitted");
    expect(clearDraft).toHaveBeenCalledWith("sent");
  });

  function queueingComposer(queueMessage: (input: { letGo: () => void }) => Promise<void>) {
    const composer = {
      text: "  queued message  ",
      attachments: [{ id: "img-1" }],
      error: null as string | null,
      draft: "active",
      isProcessing: false,
    };
    const sent: string[] = [];
    const submit = () =>
      submitAgentInput({
        message: composer.text,
        attachments: composer.attachments,
        isAgentRunning: true,
        canSubmit: true,
        queueMessage,
        submitMessage: async ({ message }) => {
          sent.push(message);
        },
        getDraftRevision: () => 0,
        clearDraft: (lifecycle) => {
          composer.draft = lifecycle;
        },
        clearInput: () => {
          composer.text = "";
          composer.attachments = [];
        },
        returnToInput: ({ message, attachments }) => {
          composer.text = message;
          composer.attachments = attachments;
        },
        setSendError: (message) => {
          composer.error = message;
        },
        setIsProcessing: (isProcessing) => {
          composer.isProcessing = isProcessing;
        },
      });
    return { composer, sent, submit };
  }

  it("queues while the agent is running and stays busy until the host accepts", async () => {
    const accepted = createDeferredPromise<void>();
    const { composer, sent, submit } = queueingComposer(() => accepted.promise);

    const result = submit();

    expect(composer).toMatchObject({ text: "", attachments: [], isProcessing: true });
    accepted.resolve();
    await expect(result).resolves.toBe("queued");
    expect(composer).toMatchObject({ draft: "sent", isProcessing: false, error: null });
    expect(sent).toEqual([]);
  });

  it("a send that let go of the box does not free it again from a later one", async () => {
    const ends = [createDeferredPromise<void>(), createDeferredPromise<void>()];
    const letGo: Array<() => void> = [];
    const { composer, submit } = queueingComposer((input) => {
      letGo.push(input.letGo);
      return ends[letGo.length - 1]!.promise;
    });

    const first = submit();
    letGo[0]!();
    expect(composer.isProcessing).toBe(false);
    composer.text = "the next one";
    const second = submit();
    expect(composer.isProcessing).toBe(true);
    ends[0]!.resolve();
    await first;
    expect(composer.isProcessing).toBe(true);
    ends[1]!.resolve();
    await second;
    expect(composer.isProcessing).toBe(false);
  });

  it("restores the composer when the host does not accept a queued message", async () => {
    const { composer, submit } = queueingComposer(async () => {
      throw new Error("Host disconnected");
    });

    await expect(submit()).resolves.toBe("failed");

    expect(composer).toEqual({
      text: "queued message",
      attachments: [{ id: "img-1" }],
      error: "Host disconnected",
      draft: "active",
      isProcessing: false,
    });
  });

  it("says the host is reconnecting when a lost connection kept the message from leaving", async () => {
    const { composer, submit } = queueingComposer(async () => {
      throw new DaemonConnectionError("Transport closed (code 1005)", "DAEMON_CONNECTION_LOST");
    });

    await expect(submit()).resolves.toBe("failed");

    expect(composer).toMatchObject({
      text: "queued message",
      error: "Not sent: the host is reconnecting. Try again in a moment.",
    });
  });

  it("says delivery is unconfirmed when the message may have reached the host", async () => {
    const { composer, submit } = queueingComposer(async () => {
      throw new DaemonConnectionError("Transport closed (code 1005)", "DAEMON_CONNECTION_LOST", {
        outcome: "unknown",
      });
    });

    await expect(submit()).resolves.toBe("failed");

    expect(composer.error).toBe(
      "Connection lost. Paseo could not confirm that your message was sent.",
    );
  });

  it("says delivery is unconfirmed when the host itself cannot tell", async () => {
    const { composer, submit } = queueingComposer(async () => {
      throw new Error("agent_request_outcome_unknown");
    });

    await expect(submit()).resolves.toBe("failed");

    expect(composer).toMatchObject({
      text: "queued message",
      error: "Connection lost. Paseo could not confirm that your message was sent.",
    });
  });

  it("restores the composer when submit fails", async () => {
    const submitError = new Error("No host selected");
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {
      throw submitError;
    });
    const clearDraft = vi.fn();
    const clearInput = vi.fn();
    const returnToInput = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();
    const onSubmitError = vi.fn();
    const attachments = [{ id: "img-1" }];

    await expect(
      submitAgentInput({
        message: "  hello world  ",
        attachments,
        isAgentRunning: false,
        canSubmit: true,
        queueMessage,
        submitMessage,
        getDraftRevision: () => 0,
        clearDraft,
        clearInput,
        returnToInput,
        setSendError,
        setIsProcessing,
        onSubmitError,
      }),
    ).resolves.toBe("failed");

    expect(onSubmitError).toHaveBeenCalledWith(submitError);
    expect(clearInput).toHaveBeenCalledOnce();
    expect(returnToInput).toHaveBeenCalledWith({ message: "hello world", attachments });
    expect(setSendError).toHaveBeenNthCalledWith(1, null);
    expect(setSendError).toHaveBeenNthCalledWith(2, "No host selected");
    expect(setIsProcessing).toHaveBeenNthCalledWith(1, true);
    expect(setIsProcessing).toHaveBeenNthCalledWith(2, false);
    expect(clearDraft).not.toHaveBeenCalled();
  });

  it("restores a steered active-turn draft after an ambiguous immediate-send error", async () => {
    const error = new Error("connection lost after delivery");
    const clearInput = vi.fn();
    const returnToInput = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    await expect(
      submitAgentInput({
        message: "  steer this turn  ",
        attachments: [{ id: "img-1" }],
        forceSend: true,
        isAgentRunning: true,
        canSubmit: true,
        queueMessage: vi.fn(),
        submitMessage: async () => {
          throw error;
        },
        getDraftRevision: () => 0,
        clearDraft: vi.fn(),
        clearInput,
        returnToInput,
        setSendError,
        setIsProcessing,
      }),
    ).resolves.toBe("failed");

    expect(clearInput).toHaveBeenCalledOnce();
    expect(returnToInput).toHaveBeenCalledWith({
      message: "steer this turn",
      attachments: [{ id: "img-1" }],
    });
    expect(setSendError).toHaveBeenLastCalledWith("connection lost after delivery");
  });

  it("submits when empty submit is explicitly allowed", async () => {
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {});
    const clearDraft = vi.fn();
    const clearInput = vi.fn();
    const returnToInput = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    await expect(
      submitAgentInput({
        message: "   ",
        attachments: [],
        allowEmptySubmit: true,
        isAgentRunning: false,
        canSubmit: true,
        queueMessage,
        submitMessage,
        getDraftRevision: () => 0,
        clearDraft,
        clearInput,
        returnToInput,
        setSendError,
        setIsProcessing,
      }),
    ).resolves.toBe("submitted");

    expect(queueMessage).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledWith({
      message: "",
      attachments: [],
      letGo: expect.any(Function),
    });
    expect(clearDraft).toHaveBeenCalledWith("sent");
  });

  it("keeps queued image files on disk when draft clearing schedules GC and restores them intact if queueing fails", async () => {
    const fileSystem = createTestAttachmentFileSystem();
    const store = createLocalFileAttachmentStore({
      storageType: "native-file",
      baseDirectoryName: "attachments",
      fileSystem,
      resolvePreviewUrl: async (attachment) => attachment.storageKey,
    });
    __setAttachmentStoreForTests(store);

    try {
      const first = await persistAttachmentFromBytes({
        id: "queued-1",
        bytes: new Uint8Array([10, 20]),
        mimeType: "image/png",
      });
      const second = await persistAttachmentFromBytes({
        id: "queued-2",
        bytes: new Uint8Array([30, 40]),
        mimeType: "image/png",
      });

      let draftAttachments: UserComposerAttachment[] = [
        { kind: "image", metadata: first },
        { kind: "image", metadata: second },
      ];
      let revision = 0;
      const pendingGcs: Promise<void>[] = [];
      const runScheduledGc = async () => {
        await Promise.resolve();
        const referencedIds = new Set<string>();
        for (const entry of draftAttachments) {
          if (entry.kind === "image") {
            referencedIds.add(entry.metadata.id);
          }
        }
        await garbageCollectAttachments({ referencedIds });
      };
      const scheduleGc = () => {
        pendingGcs.push(runScheduledGc());
      };

      const result = await submitAgentInput<UserComposerAttachment>({
        message: "queued follow-up",
        attachments: draftAttachments,
        isAgentRunning: true,
        canSubmit: true,
        queueMessage: async ({ attachments }) => {
          // Yield to let the microtask GC triggered by clearInput run before reads.
          await Promise.all(pendingGcs);
          for (const attachment of attachments) {
            if (attachment.kind === "image") {
              await readAttachmentBytes(attachment.metadata);
            }
          }
          throw new Error("Host disconnected");
        },
        submitMessage: vi.fn(),
        getDraftRevision: () => revision,
        clearDraft: vi.fn(),
        clearInput: () => {
          draftAttachments = [];
          revision += 1;
          scheduleGc();
        },
        returnToInput: (returned) => {
          draftAttachments = returned.attachments;
          revision += 1;
          scheduleGc();
        },
        setSendError: vi.fn(),
        setIsProcessing: vi.fn(),
      });

      await Promise.all(pendingGcs);

      expect(result).toBe("failed");
      expect(draftAttachments).toHaveLength(2);
      await expect(readAttachmentBytes(first)).resolves.toEqual(new Uint8Array([10, 20]));
      await expect(readAttachmentBytes(second)).resolves.toEqual(new Uint8Array([30, 40]));
    } finally {
      __setAttachmentStoreForTests(null);
    }
  });

  it("releases queued image holds after a successful queue submission so unreferenced files can be collected", async () => {
    const fileSystem = createTestAttachmentFileSystem();
    const store = createLocalFileAttachmentStore({
      storageType: "native-file",
      baseDirectoryName: "attachments",
      fileSystem,
      resolvePreviewUrl: async (attachment) => attachment.storageKey,
    });
    __setAttachmentStoreForTests(store);

    try {
      const image = await persistAttachmentFromBytes({
        id: "queued-success",
        bytes: new Uint8Array([7, 8, 9]),
        mimeType: "image/png",
      });
      let draftAttachments: UserComposerAttachment[] = [{ kind: "image", metadata: image }];
      let revision = 0;

      const result = await submitAgentInput<UserComposerAttachment>({
        message: "queued ok",
        attachments: draftAttachments,
        isAgentRunning: true,
        canSubmit: true,
        queueMessage: async () => {
          await garbageCollectAttachments({ referencedIds: new Set() });
          await expect(readAttachmentBytes(image)).resolves.toEqual(new Uint8Array([7, 8, 9]));
        },
        submitMessage: vi.fn(),
        getDraftRevision: () => revision,
        clearDraft: vi.fn(),
        clearInput: () => {
          draftAttachments = [];
          revision += 1;
        },
        returnToInput: vi.fn(),
        setSendError: vi.fn(),
        setIsProcessing: vi.fn(),
      });

      expect(result).toBe("queued");
      await garbageCollectAttachments({ referencedIds: new Set() });
      expect(fileSystem.files.size).toBe(0);
    } finally {
      __setAttachmentStoreForTests(null);
    }
  });
});
