import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  record,
} from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AttachmentMetadata } from "@/attachments/types";
import { createUserMessage } from "@/types/stream";

const { asyncStorage, gcCalls } = vi.hoisted(() => ({
  asyncStorage: new Map<string, string>(),
  gcCalls: [] as ReadonlySet<string>[],
}));

vi.hoisted(() => {
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => asyncStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      asyncStorage.set(key, value);
    },
    removeItem: async (key: string) => {
      asyncStorage.delete(key);
    },
  },
}));

vi.mock("@/attachments/service", () => ({
  garbageCollectAttachments: async (input: { referencedIds: ReadonlySet<string> }) => {
    gcCalls.push(input.referencedIds);
  },
  persistAttachmentFromDataUrl: async () => {
    throw new Error("unused");
  },
  persistAttachmentFromFileUri: async () => {
    throw new Error("unused");
  },
}));

const { useDraftStore } = await import("@/stores/draft-store");
const { useSessionStore } = await import("@/stores/session-store");
const { selectSentMessageImages, useSentMessageImagesStore } =
  await import("@/stores/sent-message-images-store");
const { createMessageSubmissionWriter, handoffCreatedAgentMessageSubmission } =
  await import("@/composer/submission/writer");

const SERVER_ID = "server-1";
const AGENT_ID = "agent-1";

function image(id: string): AttachmentMetadata {
  return {
    id,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: id,
    createdAt: 1,
  };
}

function pictures(message: number, count: number): AttachmentMetadata[] {
  return Array.from({ length: count }, (_, photo) => image(`img-${message}-${photo}`));
}

async function runGc(): Promise<ReadonlySet<string>> {
  const before = gcCalls.length;
  // Any draft write schedules a GC pass.
  useDraftStore.getState().saveCreateModalDraft(null);
  await vi.waitFor(() => expect(gcCalls.length).toBeGreaterThan(before));
  return gcCalls[gcCalls.length - 1];
}

const photoMessages = array(
  record({
    photos: integer({ min: 1, max: 3 }),
    outcome: constantFrom("sent", "not sent"),
    // A host that names only its own id gave it to the app while the sent row was on screen.
    hostKnowsItAs: constantFrom("its own id", "the id he sent it with", "both ids"),
  }),
  { minLength: 1, maxLength: 5 },
);

it("rule: the pictures of a message he sent stay on it after the chat is read from the host again", async () => {
  await assertProperty(
    asyncProperty(
      photoMessages,
      boolean(),
      boolean(),
      async (messages, tracksSends, startsChat) => {
        useSentMessageImagesStore.setState({ byAgent: {} });
        const store = useSessionStore.getState();
        store.clearSession(SERVER_ID);
        store.initializeSession(SERVER_ID, null as unknown as DaemonClient);
        store.updateSessionServerInfo(SERVER_ID, {
          serverId: SERVER_ID,
          hostname: "devbox",
          version: "0.23.0",
          features: { canonicalSubmittedPrompts: tracksSends },
        });
        const writer = createMessageSubmissionWriter(SERVER_ID);
        const sent = messages.map(({ photos, outcome, hostKnowsItAs }, index) => {
          const id = `client-${index}`;
          const images = pictures(index, photos);
          const message = createUserMessage({
            clientMessageId: id,
            text: "look",
            timestamp: new Date(1),
            images,
          });
          // The first message of a new chat went out with the request that made the chat.
          const isFirst = startsChat && index === 0;
          const isSent = isFirst || outcome === "sent";
          if (isFirst) {
            handoffCreatedAgentMessageSubmission(SERVER_ID, AGENT_ID, message);
          } else {
            writer.begin(AGENT_ID, message);
            if (isSent) writer.accept(AGENT_ID, id);
            else writer.reject(AGENT_ID, id);
          }
          const messageId = hostKnowsItAs === "the id he sent it with" ? id : `daemon-${index}`;
          if (hostKnowsItAs === "its own id") {
            useSentMessageImagesStore.getState().alias({
              serverId: SERVER_ID,
              agentId: AGENT_ID,
              fromMessageId: id,
              toMessageId: messageId,
            });
          }
          const clientMessageId = hostKnowsItAs === "its own id" ? undefined : id;
          return { clientMessageId, images: isSent ? images : [], messageId };
        });
        // A rewind or a new start of the app: the host's rows carry no pictures.
        useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
          tail: sent.map(({ clientMessageId, messageId }) =>
            createUserMessage({
              messageId,
              clientMessageId,
              text: "look",
              timestamp: new Date(1),
            }),
          ),
          head: [],
        });

        const keptFiles = await runGc();
        for (const { clientMessageId, images, messageId } of sent) {
          const shown = selectSentMessageImages(useSentMessageImagesStore.getState(), {
            serverId: SERVER_ID,
            agentId: AGENT_ID,
            messageIds: [clientMessageId, messageId],
          });
          expect(shown).toEqual(images);
          for (const picture of images) expect(keptFiles.has(picture.id)).toBe(true);
        }
      },
    ),
    // Each run waits for a real clean-up of the files.
    { numRuns: 25 },
  );
});

describe("attachment GC and sent-message images", () => {
  beforeEach(() => {
    gcCalls.length = 0;
    useSentMessageImagesStore.setState({ byAgent: {} });
    useSessionStore.getState().initializeSession(SERVER_ID, null as unknown as DaemonClient);
  });

  it("keeps images of a sent message after the timeline is replaced with rows that carry none", async () => {
    useSentMessageImagesStore.getState().record({
      serverId: SERVER_ID,
      agentId: AGENT_ID,
      messageId: "client-1",
      images: [image("img-1")],
    });
    const optimistic = createUserMessage({
      clientMessageId: "client-1",
      text: "look",
      timestamp: new Date(1),
      images: [image("img-1")],
    });
    useSessionStore
      .getState()
      .setAgentStreamState(SERVER_ID, AGENT_ID, { tail: [optimistic], head: [] });
    expect([...(await runGc())]).toContain("img-1");

    // Rewind / reload: the daemon rebuilds the row without images.
    const canonical = createUserMessage({
      messageId: "daemon-1",
      clientMessageId: "client-1",
      text: "look",
      timestamp: new Date(1),
    });
    useSessionStore
      .getState()
      .setAgentStreamState(SERVER_ID, AGENT_ID, { tail: [canonical], head: [] });
    expect([...(await runGc())]).toContain("img-1");
  });

  it("stops referencing an image once its sent-message entry is removed", async () => {
    useSentMessageImagesStore.getState().record({
      serverId: SERVER_ID,
      agentId: AGENT_ID,
      messageId: "client-1",
      images: [image("img-1")],
    });
    useSentMessageImagesStore
      .getState()
      .remove({ serverId: SERVER_ID, agentId: AGENT_ID, messageId: "client-1" });

    expect([...(await runGc())]).not.toContain("img-1");
  });
});
