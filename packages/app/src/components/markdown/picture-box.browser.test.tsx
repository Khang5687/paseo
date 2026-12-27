import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { useMemo } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  integer,
  record as shape,
} from "fast-check";
import { afterEach, beforeEach, expect, it } from "vitest";
import { defaultWorkspaceImageReadCoordinator } from "@/assistant-image/file-acquisition";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import type { AttachmentStore } from "@/attachments/types";
import { MarkdownRenderer } from "./renderer";

interface Picture {
  width: number;
  height: number;
  /** Its file header gives its size, as in a PNG. An SVG has no such header. */
  known: boolean;
}

function createMemoryStore(): AttachmentStore {
  const blobs = new Map<string, Blob>();
  return {
    storageType: "web-indexeddb",
    async openWriter() {
      throw new Error("openWriter is not used here");
    },
    async save({ id = "picture", mimeType = "image/png", source, fileName }) {
      const bytes = source.kind === "bytes" ? new Uint8Array(source.bytes) : new Uint8Array();
      blobs.set(id, new Blob([bytes], { type: mimeType }));
      return {
        id,
        mimeType,
        storageType: "web-indexeddb",
        storageKey: id,
        fileName,
        createdAt: 1,
      };
    },
    async encodeBase64() {
      return "";
    },
    async readBytes() {
      return new Uint8Array();
    },
    async resolvePreviewUrl({ attachment }) {
      return URL.createObjectURL(blobs.get(attachment.id)!);
    },
    async releasePreviewUrl({ url }) {
      URL.revokeObjectURL(url);
    },
    async delete() {},
    async garbageCollect() {},
  };
}

async function drawPicture({ width, height, known }: Picture) {
  if (!known) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="red"/></svg>`;
    return { mime: "image/svg+xml", bytes: new TextEncoder().encode(svg) };
  }
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.fillRect(0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return { mime: "image/png", bytes: new Uint8Array(await blob.arrayBuffer()) };
}

interface ReplyProps {
  text: string;
  width: number;
  client: DaemonClient;
  occurrenceKey: string;
}

function Reply({ text, width, client, occurrenceKey }: ReplyProps) {
  const queries = useMemo(() => new QueryClient(), []);
  const style = useMemo(() => ({ width }), [width]);
  return (
    <QueryClientProvider client={queries}>
      <div style={style}>
        <MarkdownRenderer
          text={text}
          serverId="srv_pictures"
          workspaceRoot="/repo"
          client={client}
          occurrenceKey={occurrenceKey}
        />
      </div>
    </QueryClientProvider>
  );
}

let replies = 0;

function hostWith(files: { mime: string; bytes: Uint8Array }[], revision: string): DaemonClient {
  return {
    async readFileConditional(_cwd: string, path: string) {
      const file = files[Number(/(\d+)\.\w+$/.exec(path)![1])]!;
      return {
        status: "modified" as const,
        kind: "image" as const,
        path,
        mime: file.mime,
        size: file.bytes.byteLength,
        modifiedAt: "2026-12-23T00:00:00.000Z",
        revision,
        bytes: file.bytes,
      };
    },
  } as unknown as DaemonClient;
}

/** A reply with these pictures. `show` opens it; showing it again is opening the chat again. */
async function createReply(pictures: Picture[], width: number) {
  const occurrenceKey = `reply-${++replies}`;
  const files = await Promise.all(pictures.map(drawPicture));
  const client = hostWith(files, occurrenceKey);
  const text = pictures
    .map(({ known }, index) => `![Picture](${occurrenceKey}/${index}.${known ? "png" : "svg"})`)
    .join("\n\n");
  return {
    show() {
      render(<Reply text={text} width={width} client={client} occurrenceKey={occurrenceKey} />);
      return shownImages();
    },
  };
}

const heights = (images: HTMLImageElement[]) =>
  images.map((image) => image.getBoundingClientRect().height);

const shownImages = () => [...document.querySelectorAll("img")];

async function picturesLoaded(count: number) {
  await waitFor(() => {
    const images = shownImages();
    expect(images).toHaveLength(count);
    for (const image of images) {
      expect(image.src.startsWith("blob:") && image.complete && image.naturalWidth > 0).toBe(true);
    }
  });
}

function expectHeights(actual: number[], expected: number[]) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((height, index) => expect(Math.abs(height - expected[index]!)).toBeLessThan(1.5));
}

beforeEach(() => {
  defaultWorkspaceImageReadCoordinator.clear();
  __setAttachmentStoreForTests(createMemoryStore());
});

afterEach(() => {
  cleanup();
  __setAttachmentStoreForTests(null);
});

const pictures = array(
  shape({
    width: integer({ min: 8, max: 1600 }),
    height: integer({ min: 8, max: 1600 }),
    known: boolean(),
  }),
  { minLength: 1, maxLength: 3 },
);

it("rule: a picture has no empty space above or below it, and opening the chat again moves nothing", async () => {
  await assertProperty(
    asyncProperty(pictures, integer({ min: 320, max: 1700 }), async (drawn, width) => {
      cleanup();
      const reply = await createReply(drawn, width);
      // As high as the picture is at the chat's width, up to 320. A size nobody knows keeps 320.
      const expected = drawn.map((picture) =>
        picture.known ? Math.min(320, (width * picture.height) / picture.width) : 320,
      );
      reply.show();
      await picturesLoaded(drawn.length);
      expectHeights(heights(shownImages()), expected);
      cleanup();
      expectHeights(heights(reply.show()), expected);
      await picturesLoaded(drawn.length);
      expectHeights(heights(shownImages()), expected);
    }),
    { numRuns: 25 },
  );
});

it("gives a wide screenshot on a phone its own height, not a 320 px box", async () => {
  const reply = await createReply([{ width: 1280, height: 720, known: true }], 358);
  reply.show();
  await picturesLoaded(1);
  expectHeights(heights(shownImages()), [201]);
});
