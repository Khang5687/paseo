import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => {
  const memory = new Map<string, string>();
  return {
    default: {
      getItem: async (key: string) => memory.get(key) ?? null,
      setItem: async (key: string, value: string) => void memory.set(key, value),
      removeItem: async (key: string) => void memory.delete(key),
    },
  };
});

import type { AttachmentMetadata } from "@/attachments/types";
import {
  keepNewest,
  nextPinNumber,
  rememberMarkedPhoto,
  selectNumberedPhotos,
  useMarkupStore,
  type MarkedPhoto,
} from "./store";

function photo(id: string): AttachmentMetadata {
  return {
    id,
    mimeType: "image/png",
    storageType: "native-file",
    storageKey: `/files/${id}.png`,
    createdAt: 0,
  } as AttachmentMetadata;
}

beforeEach(() => useMarkupStore.setState({ photos: {} }));

describe("marked photos", () => {
  it("learns where a marked photo was sent, and only once", () => {
    rememberMarkedPhoto({ photo: photo("p1"), numbered: [{ number: 1, text: "x" }], marked: true });
    const store = useMarkupStore.getState();
    store.markSent({ serverId: "s", agentId: "a", at: 100, imageIds: ["p1", "other"] });
    store.markSent({ serverId: "s", agentId: "b", at: 200, imageIds: ["p1"] });
    expect(useMarkupStore.getState().photos.p1?.sent).toEqual({
      serverId: "s",
      agentId: "a",
      at: 100,
    });
    expect(useMarkupStore.getState().photos.other).toBeUndefined();
  });

  it("skips a photo that was only cropped, and keeps earlier pins on a photo edited again", () => {
    rememberMarkedPhoto({ photo: photo("cropped"), numbered: [], marked: false });
    expect(useMarkupStore.getState().photos.cropped).toBeUndefined();

    rememberMarkedPhoto({ photo: photo("v1"), numbered: [{ number: 1, text: "a" }], marked: true });
    rememberMarkedPhoto({
      from: "v1",
      photo: photo("v2"),
      numbered: [{ number: 2, text: "b" }],
      marked: true,
    });
    expect(useMarkupStore.getState().photos.v2?.numbered.map((entry) => entry.number)).toEqual([
      1, 2,
    ]);
    expect(nextPinNumber("v2")).toBe(3);
    expect(nextPinNumber("cropped")).toBe(1);
  });

  it("lists only the message's photos that have numbers, in message order", () => {
    rememberMarkedPhoto({ photo: photo("a"), numbered: [{ number: 1, text: "" }], marked: true });
    rememberMarkedPhoto({ photo: photo("drawn"), numbered: [], marked: true });
    rememberMarkedPhoto({ photo: photo("b"), numbered: [{ number: 1, text: "" }], marked: true });
    const found = selectNumberedPhotos(useMarkupStore.getState().photos, ["b", "drawn", "x", "a"]);
    expect(found.map((marked) => marked.photo.id)).toEqual(["b", "a"]);
  });

  it("keeps the newest marked photos when over the limit", () => {
    const photos: Record<string, MarkedPhoto> = {};
    for (const [index, id] of ["old", "mid", "new"].entries()) {
      photos[id] = { photo: photo(id), numbered: [], markedAt: index };
    }
    expect(Object.keys(keepNewest(photos, 2)).sort()).toEqual(["mid", "new"]);
  });
});
