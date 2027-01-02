import { array, assert as assertProperty, boolean, property, record as shape } from "fast-check";
import { expect, it } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import type { DaemonUploadedImageAttachment } from "@/types/stream";
import { chooseMessageImages } from "./use-user-message-files";

/** One picture as a place keeps it: an id of its own there, the same file name everywhere. */
function copyOf(place: string, picture: number): AttachmentMetadata {
  return {
    id: `${place}-${picture}`,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: `${place}-${picture}`,
    fileName: `${picture}.png`,
    createdAt: 1,
  };
}

function uploadOf(picture: number): DaemonUploadedImageAttachment {
  return {
    id: `upload-${picture}`,
    mimeType: "image/png",
    storageType: "daemon-upload",
    fileName: `${picture}.png`,
    path: `/uploads/${picture}.png`,
    size: 1,
  };
}

it("rule: a sent message has each of its pictures once, however many places keep a copy", () => {
  assertProperty(
    property(
      shape({
        // One entry per picture sent: did reading it back from the host work (yet)?
        readBack: array(boolean(), { maxLength: 6 }),
        sentFromHere: boolean(),
        hostHasRecords: boolean(),
      }),
      ({ readBack, sentFromHere, hostHasRecords }) => {
        const shown = chooseMessageImages({
          localImages: sentFromHere ? readBack.map((_, i) => copyOf("local", i)) : [],
          uploadedImages: hostHasRecords ? readBack.map((_, i) => uploadOf(i)) : [],
          hostImages: readBack.map((read, i) => (read ? copyOf("host", i) : null)),
        });
        const allKnown = sentFromHere || hostHasRecords;
        const expected = readBack.flatMap((read, i) => (allKnown || read ? [`${i}.png`] : []));
        expect(shown.map((image) => image.fileName)).toEqual(expected);
      },
    ),
  );
});

it("shows one picture after a reload, when this client and the host both still have it", () => {
  const shown = chooseMessageImages({
    localImages: [copyOf("local", 0)],
    uploadedImages: [uploadOf(0)],
    hostImages: [],
  });
  expect(shown.map((image) => image.id)).toEqual(["local-0"]);
});
