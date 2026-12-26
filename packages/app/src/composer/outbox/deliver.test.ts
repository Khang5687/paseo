import { assert as assertProperty, asyncProperty, integer, nat, uniqueArray } from "fast-check";
import { describe, expect, it } from "vitest";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import type { UploadedFileAttachment } from "@getpaseo/protocol/messages";
import type { AttachmentMetadata } from "@/attachments/types";
import type { DeliveryCheckPage } from "@/composer/submission/delivery";
import { deliverOutboxEntry, type OutboxClient, type OutboxDeliveryPorts } from "./deliver";
import type { OutboxEntry } from "./model";

function photo(id: string): AttachmentMetadata {
  return {
    id,
    mimeType: "image/jpeg",
    storageType: "native-file",
    storageKey: `/photos/${id}.jpg`,
    fileName: `${id}.jpg`,
    byteSize: 3,
    createdAt: 1,
  };
}

function entry(photoCount: number, overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    id: "msg-1",
    serverId: "host",
    agentId: "agent",
    text: "look at these",
    spoken: false,
    attachments: Array.from({ length: photoCount }, (_, index) => ({
      kind: "image" as const,
      metadata: photo(`p${index + 1}`),
    })),
    attachmentSubmitFormat: "forge",
    activeTurnBehavior: null,
    uploads: [],
    sendStarted: false,
    since: { epoch: "e1", seq: 10 },
    createdAt: 1,
    failure: null,
    ...overrides,
  };
}

const lost = () => new DaemonConnectionError("Connection lost", "DAEMON_CONNECTION_LOST");

/**
 * A host whose connection drops on chosen calls. The message lands in its history when the send
 * reaches it, even if the answer is lost on the way back.
 */
class FakeHost {
  uploaded: string[] = [];
  sends: Array<{ text: string; messageId: string; attachments: unknown[] }> = [];
  history: string[] = [];
  /** Upload number (1-based, counting every try) on which the connection drops. */
  dropOnUpload = new Set<number>();
  /** Send number (1-based) whose answer is lost after the host took it. */
  loseAnswerOnSend = new Set<number>();
  /** Send number (1-based) that never reaches the host. */
  dropBeforeSend = new Set<number>();
  uploadError: string | null = null;
  private uploadCalls = 0;

  client(): OutboxClient {
    return {
      uploadFile: async (input) => {
        this.uploadCalls += 1;
        if (this.dropOnUpload.has(this.uploadCalls)) throw lost();
        if (this.uploadError) return { file: null, error: this.uploadError };
        this.uploaded.push(input.fileName);
        const file: UploadedFileAttachment = {
          type: "uploaded_file",
          id: `upload-${input.fileName}`,
          fileName: input.fileName,
          mimeType: input.mimeType,
          size: input.bytes?.byteLength ?? 0,
          path: `/uploads/${input.fileName}`,
        };
        return { file, error: null };
      },
      sendAgentMessage: async (_agentId, text, options) => {
        const call = this.sends.length + 1;
        this.sends.push({ text, messageId: options.messageId, attachments: options.attachments });
        if (this.dropBeforeSend.has(call)) throw lost();
        this.history.push(options.messageId);
        if (this.loseAnswerOnSend.has(call)) {
          throw new DaemonConnectionError("Connection lost", "DAEMON_CONNECTION_LOST", {
            outcome: "unknown",
          });
        }
        return { deliveryStatus: "sent" };
      },
      fetchAgentTimeline: async () => {
        const entries: DeliveryCheckPage["entries"] = this.history.map((messageId, index) => ({
          provider: "claude",
          item: { type: "user_message", text: "look at these", messageId },
          timestamp: "2026-12-14T00:00:00.000Z",
          seqStart: 11 + index,
          seqEnd: 11 + index,
          sourceSeqRanges: [{ startSeq: 11 + index, endSeq: 11 + index }],
          collapsed: [],
        }));
        return { entries, hasNewer: false, endCursor: null };
      },
    };
  }
}

function ports(host: FakeHost, saved: OutboxEntry[] = []): OutboxDeliveryPorts {
  return {
    waitForClient: async () => host.client(),
    readBytes: async () => new Uint8Array([1, 2, 3]),
    uploadLimitBytes: async () => 1024,
    save: (next) => saved.push(next),
    place: { myTurn: async () => true, setLeft: () => {} },
  };
}

const drops = (max: number) => uniqueArray(integer({ min: 1, max }), { maxLength: 4 });

it("rule: photos he sends reach the agent once and all together, however often the connection drops", async () => {
  await assertProperty(
    asyncProperty(nat(5), drops(8), drops(4), drops(4), async (extra, uploads, answers, sends) => {
      const photoCount = extra + 1;
      const host = new FakeHost();
      host.dropOnUpload = new Set(uploads);
      host.loseAnswerOnSend = new Set(answers);
      host.dropBeforeSend = new Set(sends);

      const outcome = await deliverOutboxEntry(entry(photoCount), ports(host)).catch(
        () => "not sent",
      );

      expect(outcome).toBe("delivered");
      expect(host.history).toEqual(["msg-1"]);
      const names = Array.from({ length: photoCount }, (_, index) => `p${index + 1}.jpg`);
      expect(host.uploaded).toEqual(names);
      expect(host.sends.at(-1)!.attachments).toHaveLength(photoCount);
    }),
  );
});

describe("deliverOutboxEntry", () => {
  it("picks up a send cut off mid-upload without uploading the done photos again", async () => {
    const host = new FakeHost();
    host.dropOnUpload.add(3);
    const saved: OutboxEntry[] = [];

    await expect(deliverOutboxEntry(entry(4), ports(host, saved))).resolves.toBe("delivered");

    expect(host.uploaded).toEqual(["p1.jpg", "p2.jpg", "p3.jpg", "p4.jpg"]);
    expect(host.sends).toHaveLength(1);
    expect(host.sends[0]!.messageId).toBe("msg-1");
    expect(host.sends[0]!.attachments).toHaveLength(4);
    // Progress was saved after each photo, so an app restart resumes from the right photo.
    expect(saved.map((next) => next.uploads.length)).toEqual([1, 2, 3, 4, 4]);
  });

  it("resumes a saved entry from the photo after the last one uploaded", async () => {
    const host = new FakeHost();
    const resumed = entry(4, {
      uploads: [
        {
          type: "uploaded_file",
          id: "u1",
          fileName: "p1.jpg",
          mimeType: "image/jpeg",
          size: 3,
          path: "/uploads/p1.jpg",
          role: "image",
        },
        null,
      ],
    });

    await expect(deliverOutboxEntry(resumed, ports(host))).resolves.toBe("delivered");

    expect(host.uploaded).toEqual(["p3.jpg", "p4.jpg"]);
    // The photo that could not be read stays out; the other three go.
    expect(host.sends[0]!.attachments).toHaveLength(3);
  });

  it("does not send again when the host took the message and only its answer was lost", async () => {
    const host = new FakeHost();
    host.loseAnswerOnSend.add(1);

    await expect(deliverOutboxEntry(entry(2), ports(host))).resolves.toBe("delivered");

    expect(host.sends).toHaveLength(1);
    expect(host.history).toEqual(["msg-1"]);
  });

  it("sends again, with the same id, when the message never reached the host", async () => {
    const host = new FakeHost();
    host.dropBeforeSend.add(1);

    await expect(deliverOutboxEntry(entry(2), ports(host))).resolves.toBe("delivered");

    expect(host.sends.map((send) => send.messageId)).toEqual(["msg-1", "msg-1"]);
    expect(host.history).toEqual(["msg-1"]);
    expect(host.uploaded).toHaveLength(2);
  });

  it("ends without sending when he takes it back while the host is away", async () => {
    const host = new FakeHost();
    host.dropOnUpload.add(1);
    let waits = 0;
    const takenBack: OutboxDeliveryPorts = {
      ...ports(host),
      waitForClient: async () => (waits++ === 0 ? host.client() : null),
    };

    await expect(deliverOutboxEntry(entry(2), takenBack)).resolves.toBe("cancelled");
    expect(host.sends).toHaveLength(0);
  });

  it("can still be taken back after a send that never left the device", async () => {
    const host = new FakeHost();
    host.dropBeforeSend.add(1);
    const saved: OutboxEntry[] = [];

    await deliverOutboxEntry(entry(0), ports(host, saved));

    expect(saved.map((next) => next.sendStarted)).toEqual([true, false, true]);
  });

  it("fails at once, without retrying, when a photo is too large", async () => {
    const host = new FakeHost();
    const tooLarge: OutboxDeliveryPorts = { ...ports(host), uploadLimitBytes: async () => 2 };

    await expect(deliverOutboxEntry(entry(2), tooLarge)).rejects.toThrow(/p1\.jpg/);
    expect(host.sends).toHaveLength(0);
  });

  it("fails at once when the host refuses an upload", async () => {
    const host = new FakeHost();
    host.uploadError = "Disk full";

    await expect(deliverOutboxEntry(entry(2), ports(host))).rejects.toThrow("Disk full");
    expect(host.sends).toHaveLength(0);
  });
});
