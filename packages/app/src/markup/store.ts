import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import type { AttachmentMetadata } from "@/attachments/types";
import type { NumberedEntry } from "@/composer/photo-editor/model";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { AttachmentMetadataSchema } from "@/stores/draft-store/state";

/**
 * Photos marked in the photo editor, kept on this device (docs/photo-edit.md, "After you send").
 * The host's timeline has no idea which photo carried which pins, so the pins and their notes live
 * here by the photo's attachment id, which the sent message keeps after a reload. Sending adds the
 * chat and the time, so a later reply can tick the pins and a later shot can be compared.
 */

const MARKUP_STORE_VERSION = 1;
/** Older entries go first; a chat rarely looks back further than its last few marked shots. */
const MAX_MARKED_PHOTOS = 200;

export interface MarkedPhotoSend {
  serverId: string;
  agentId: string;
  /** When the message went, in ms. */
  at: number;
}

export interface MarkedPhoto {
  photo: AttachmentMetadata;
  numbered: NumberedEntry[];
  markedAt: number;
  /** Drawn on a blank page, so it is nothing to compare a new picture with. */
  sketch?: boolean;
  sent?: MarkedPhotoSend;
}

const NumberedEntrySchema = z.strictObject({ number: z.number(), text: z.string() });
const MarkedPhotoSchema = z.strictObject({
  photo: AttachmentMetadataSchema,
  numbered: z.array(NumberedEntrySchema),
  markedAt: z.number(),
  sketch: z.boolean().optional(),
  sent: z.strictObject({ serverId: z.string(), agentId: z.string(), at: z.number() }).optional(),
});
const PersistedSchema = z.strictObject({
  photos: z.record(z.string(), MarkedPhotoSchema),
});

interface MarkupState {
  photos: Record<string, MarkedPhoto>;
  recordMarked: (input: Omit<MarkedPhoto, "markedAt" | "sent">) => void;
  /** Called with every sent message's images; only the marked ones are kept. */
  markSent: (input: MarkedPhotoSend & { imageIds: readonly string[] }) => void;
}

export function keepNewest(
  photos: Record<string, MarkedPhoto>,
  limit: number,
): Record<string, MarkedPhoto> {
  const entries = Object.entries(photos);
  if (entries.length <= limit) return photos;
  entries.sort(([, a], [, b]) => b.markedAt - a.markedAt);
  return Object.fromEntries(entries.slice(0, limit));
}

export const useMarkupStore = create<MarkupState>()(
  persist(
    (set) => ({
      photos: {},
      recordMarked: (marked) =>
        set((state) => ({
          photos: keepNewest(
            { ...state.photos, [marked.photo.id]: { ...marked, markedAt: Date.now() } },
            MAX_MARKED_PHOTOS,
          ),
        })),
      markSent: ({ serverId, agentId, at, imageIds }) =>
        set((state) => {
          const updates: Record<string, MarkedPhoto> = {};
          for (const id of imageIds) {
            const marked = state.photos[id];
            if (marked && !marked.sent) {
              updates[id] = { ...marked, sent: { serverId, agentId, at } };
            }
          }
          if (Object.keys(updates).length === 0) return state;
          return { photos: { ...state.photos, ...updates } };
        }),
    }),
    {
      name: "paseo-markup-photos",
      version: MARKUP_STORE_VERSION,
      storage: createValidatedPersistStorage(AsyncStorage, PersistedSchema),
      partialize: ({ photos }) => ({ photos }),
    },
  ),
);

/**
 * Keeps a photo the editor just saved. A photo marked in an earlier edit keeps that edit's
 * numbers too: they are drawn into its pixels and listed in the message already.
 */
export function rememberMarkedPhoto(input: {
  from?: string;
  photo: AttachmentMetadata;
  numbered: NumberedEntry[];
  marked: boolean;
  sketch?: boolean;
}): void {
  const store = useMarkupStore.getState();
  const earlier = input.from ? store.photos[input.from] : undefined;
  if (!input.marked && !earlier) return;
  store.recordMarked({
    photo: input.photo,
    numbered: [...(earlier?.numbered ?? []), ...input.numbered],
    ...(input.sketch ? { sketch: true } : {}),
  });
}

/**
 * The number the next pin on a photo gets: one past the numbers drawn into it already. Read from
 * the kept photos, so a draft photo edited after an app restart does not get a second pin 1.
 */
export function nextPinNumber(photoId: string): number {
  const earlier = useMarkupStore.getState().photos[photoId]?.numbered ?? [];
  return earlier.reduce((next, { number }) => Math.max(next, number + 1), 1);
}

/** The marked photos among a message's images that carry numbered marks, in image order. */
export function selectNumberedPhotos(
  photos: Record<string, MarkedPhoto>,
  imageIds: readonly string[],
): MarkedPhoto[] {
  const found: MarkedPhoto[] = [];
  for (const id of imageIds) {
    const marked = photos[id];
    if (marked && marked.numbered.length > 0) found.push(marked);
  }
  return found;
}

/**
 * The before shot for a picture an agent posted at `postedAt`: the newest marked photo sent to
 * that chat before then, sketches on a blank page left out. Null when the chat has none.
 */
export function findBeforeShot(
  photos: Record<string, MarkedPhoto>,
  input: { serverId: string; agentId: string; postedAt: number },
): MarkedPhoto | null {
  let best: MarkedPhoto | null = null;
  for (const marked of Object.values(photos)) {
    const sent = marked.sent;
    if (marked.sketch) continue;
    if (!sent || sent.serverId !== input.serverId || sent.agentId !== input.agentId) continue;
    if (sent.at > input.postedAt) continue;
    if (!best || sent.at > (best.sent?.at ?? 0)) best = marked;
  }
  return best;
}
