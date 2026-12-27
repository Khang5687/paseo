import { afterEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AttachmentMetadata, AttachmentStore } from "@/attachments/types";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import { getFileUploadLimitBytes } from "@/attachments/upload-limit-setting";
import { agentMessageText } from "@/composer/spoken-text";
import { requestDraftTabAgent, requestWorkspaceDraftAgent } from "./create-agent-request";

/** What the device keeps; an app that is killed and opened again reads the same. */
const device = vi.hoisted(() => new Map<string, string>());
const storage = vi.hoisted(() => ({ isFull: false, isUnreadable: false }));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => {
      if (storage.isUnreadable && key.includes("draft")) throw new Error("SQLITE_IOERR");
      return device.get(key) ?? null;
    },
    setItem: async (key: string, value: string) => {
      if (storage.isFull) throw new Error("QuotaExceededError");
      device.set(key, value);
    },
    removeItem: async (key: string) => {
      if (storage.isFull) throw new Error("QuotaExceededError");
      device.delete(key);
    },
  },
}));

function createFakeStore(
  bytesById: Record<string, Uint8Array>,
  options: { allowEncodeBase64?: boolean } = {},
): AttachmentStore {
  return {
    storageType: "web-indexeddb",
    async openWriter() {
      throw new Error("not used");
    },
    async save() {
      throw new Error("not used");
    },
    async encodeBase64({ attachment }) {
      if (!options.allowEncodeBase64) {
        throw new Error("encodeBase64 must not be called when uploading images");
      }
      const bytes = bytesById[attachment.id];
      if (!bytes) throw new Error(`missing ${attachment.id}`);
      return Buffer.from(bytes).toString("base64");
    },
    async readBytes({ attachment }) {
      const bytes = bytesById[attachment.id];
      if (!bytes) throw new Error(`missing ${attachment.id}`);
      return bytes;
    },
    async resolvePreviewUrl() {
      return "blob:test";
    },
    async delete() {},
    async garbageCollect() {},
  };
}

/** Takes uploads under new names, and makes one chat per creation key, as the host does. */
function createHost() {
  const chats = new Map<string, { id: string; request: string }>();
  const uploads: string[] = [];
  const link = { isLost: false };
  const client = {
    getLastServerInfoMessage: () => ({ features: { uploadedImageAttachments: true } }),
    uploadFile: async (input: { fileName: string; mimeType: string; bytes: Uint8Array }) => {
      const id = `upload_${uploads.push(input.fileName)}`;
      return {
        requestId: id,
        file: {
          type: "uploaded_file" as const,
          id,
          fileName: input.fileName,
          mimeType: input.mimeType,
          size: input.bytes.byteLength,
          path: `/uploads/${id}`,
        },
        error: null,
      };
    },
    createAgent: async ({ idempotencyKey, ...intent }: { idempotencyKey: string }) => {
      const request = JSON.stringify(intent);
      const chat = chats.get(idempotencyKey) ?? { id: `chat_${chats.size + 1}`, request };
      if (chat.request !== request) throw new Error("agent_request_key_conflict");
      chats.set(idempotencyKey, chat);
      // The chat is made, and the app is gone before it hears so.
      if (link.isLost) throw new Error("closed");
      return { id: chat.id };
    },
  } as unknown as DaemonClient;
  return { client, chats, uploads, link };
}

describe("requestDraftTabAgent", () => {
  afterEach(() => {
    __setAttachmentStoreForTests(null);
    device.clear();
    storage.isFull = false;
    storage.isUnreadable = false;
  });

  const photo = (id: string): AttachmentMetadata => ({
    id,
    mimeType: "image/jpeg",
    storageType: "web-indexeddb",
    storageKey: id,
    fileName: `${id}.jpg`,
    byteSize: 1,
    createdAt: 1,
  });
  const send = (
    client: DaemonClient,
    { prompt = "Look at these two photos", images = [photo("img1"), photo("img2")] } = {},
  ) =>
    requestDraftTabAgent(client, {
      draftId: "draft",
      request: {
        config: { provider: "claude", cwd: "/repo" },
        workspaceId: "ws-1",
        initialPrompt: prompt,
        clientMessageId: "draft:initial-message",
      },
      images,
      attachments: [],
    });

  it("lands in the first chat when the app is closed before the host's answer and sends again", async () => {
    __setAttachmentStoreForTests(
      createFakeStore({ img1: new Uint8Array([1]), img2: new Uint8Array([2]) }),
    );
    const host = createHost();

    host.link.isLost = true;
    await expect(send(host.client)).rejects.toThrow("closed");
    host.link.isLost = false;

    await expect(send(host.client)).resolves.toEqual({ id: "chat_1" });
    expect(host.chats.size).toBe(1);
    expect(host.uploads).toEqual(["img1.jpg", "img2.jpg"]);
    // Nothing is left on the device once the chat is made.
    expect([...device.keys()].filter((key) => key.includes("draft"))).toEqual([]);
  });

  it("lands in the first chat when dictated words are sent again from the box", async () => {
    const host = createHost();
    const words = "Fix the login page";

    host.link.isLost = true;
    await expect(
      send(host.client, { prompt: agentMessageText(words, true), images: [] }),
    ).rejects.toThrow("closed");
    host.link.isLost = false;

    // The app that opens again does not know the words were dictated.
    await expect(send(host.client, { prompt: words, images: [] })).resolves.toEqual({
      id: "chat_1",
    });
    expect(host.chats.size).toBe(1);
  });

  it("still sends a draft when what the device saved for it is damaged", async () => {
    __setAttachmentStoreForTests(
      createFakeStore({ img1: new Uint8Array([1]), img2: new Uint8Array([2]) }),
    );
    const host = createHost();
    host.link.isLost = true;
    await expect(send(host.client)).rejects.toThrow("closed");
    host.link.isLost = false;
    for (const key of device.keys()) if (key.includes("draft")) device.set(key, '[["img1"');

    await expect(send(host.client)).resolves.toEqual({ id: "chat_2" });
  });

  it("makes the chat on a device whose storage takes nothing more", async () => {
    __setAttachmentStoreForTests(
      createFakeStore({ img1: new Uint8Array([1]), img2: new Uint8Array([2]) }),
    );
    const host = createHost();
    // An app in use has its settings saved already.
    await getFileUploadLimitBytes();
    storage.isFull = true;

    await expect(send(host.client)).resolves.toEqual({ id: "chat_1" });
  });

  it("makes the chat on a device whose storage cannot be read", async () => {
    __setAttachmentStoreForTests(
      createFakeStore({ img1: new Uint8Array([1]), img2: new Uint8Array([2]) }),
    );
    const host = createHost();
    storage.isUnreadable = true;

    await expect(send(host.client)).resolves.toEqual({ id: "chat_1" });
  });

  it("saves nothing for typed words without pictures", async () => {
    const host = createHost();
    host.link.isLost = true;

    await expect(send(host.client, { images: [] })).rejects.toThrow("closed");
    expect([...device.keys()].filter((key) => key.includes("draft"))).toEqual([]);
  });
});

describe("requestWorkspaceDraftAgent", () => {
  afterEach(() => {
    __setAttachmentStoreForTests(null);
  });

  it("uploads draft images sequentially via uploadFile and sends them in attachments with role='image' instead of inline base64", async () => {
    const firstBytes = new Uint8Array([1, 2, 3, 4]);
    const secondBytes = new Uint8Array([5, 6, 7]);
    __setAttachmentStoreForTests(createFakeStore({ img1: firstBytes, img2: secondBytes }));

    const uploadFile = vi.fn(
      async (input: { fileName: string; mimeType: string; bytes: Uint8Array }) => ({
        requestId: `req-${input.fileName}`,
        file: {
          type: "uploaded_file" as const,
          id: `upload_${input.fileName}`,
          fileName: input.fileName,
          mimeType: input.mimeType,
          size: input.bytes.byteLength,
          path: `/home/user/.paseo/uploads/upload_${input.fileName}/${input.fileName}`,
        },
        error: null,
      }),
    );
    const createAgent = vi.fn(async (input: Record<string, unknown>) => ({
      id: "agent-new",
      ...input,
    }));
    const client = {
      uploadFile,
      createAgent,
      getLastServerInfoMessage: () => ({ features: { uploadedImageAttachments: true } }),
    } as unknown as DaemonClient;

    const images: AttachmentMetadata[] = [
      {
        id: "img1",
        mimeType: "image/jpeg",
        storageType: "web-indexeddb",
        storageKey: "img1",
        fileName: "first.jpg",
        byteSize: firstBytes.byteLength,
        createdAt: 1,
      },
      {
        id: "img2",
        mimeType: "image/png",
        storageType: "web-indexeddb",
        storageKey: "img2",
        fileName: "second.png",
        byteSize: secondBytes.byteLength,
        createdAt: 2,
      },
    ];

    await requestWorkspaceDraftAgent(client, {
      workspaceId: "ws-1",
      config: { provider: "claude", cwd: "/repo" },
      text: "Look at these two photos",
      clientMessageId: "draft:initial-message",
      images,
    });

    expect(uploadFile).toHaveBeenCalledTimes(2);
    expect(createAgent).toHaveBeenCalledTimes(1);
    const createCall = createAgent.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(createCall.images).toBeUndefined();
    expect(createCall.attachments).toEqual([
      {
        type: "uploaded_file",
        id: "upload_first.jpg",
        fileName: "first.jpg",
        mimeType: "image/jpeg",
        size: 4,
        path: "/home/user/.paseo/uploads/upload_first.jpg/first.jpg",
        role: "image",
      },
      {
        type: "uploaded_file",
        id: "upload_second.png",
        fileName: "second.png",
        mimeType: "image/png",
        size: 3,
        path: "/home/user/.paseo/uploads/upload_second.png/second.png",
        role: "image",
      },
    ]);
  });

  it("falls back to inline base64 images when the daemon does not advertise uploadedImageAttachments", async () => {
    const photoBytes = new Uint8Array([9, 8, 7, 6]);
    __setAttachmentStoreForTests(
      createFakeStore({ imgLegacy: photoBytes }, { allowEncodeBase64: true }),
    );

    const uploadFile = vi.fn(async () => {
      throw new Error("uploadFile must not be called against legacy daemons");
    });
    const createAgent = vi.fn(async (input: Record<string, unknown>) => ({
      id: "agent-legacy",
      ...input,
    }));
    const client = {
      uploadFile,
      createAgent,
      getLastServerInfoMessage: () => ({ features: {} }),
    } as unknown as DaemonClient;

    await requestWorkspaceDraftAgent(client, {
      workspaceId: "ws-legacy",
      config: { provider: "claude", cwd: "/repo" },
      text: "Inspect legacy photo",
      clientMessageId: "draft:legacy-image",
      images: [
        {
          id: "imgLegacy",
          mimeType: "image/png",
          storageType: "web-indexeddb",
          storageKey: "imgLegacy",
          fileName: "legacy.png",
          byteSize: photoBytes.byteLength,
          createdAt: 1,
        },
      ],
    });

    expect(uploadFile).not.toHaveBeenCalled();
    expect(createAgent).toHaveBeenCalledTimes(1);
    const createCall = createAgent.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(createCall.attachments).toBeUndefined();
    expect(createCall.images).toEqual([
      { data: Buffer.from(photoBytes).toString("base64"), mimeType: "image/png" },
    ]);
  });
});
