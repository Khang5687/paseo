import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  property,
  record,
} from "fast-check";
import { expect, test } from "vitest";
import type { UserComposerAttachment } from "@/attachments/types";
import { inlineRefId, inlineRefLabels } from "@/composer/attachments/inline-refs";
import type { DraftInput } from "@/stores/draft-store/state";
import { joinDrafts } from "./join-drafts";

function image(id: string): UserComposerAttachment {
  return {
    kind: "image",
    metadata: {
      id,
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: id,
      createdAt: 0,
    },
  };
}

function file(id: string): UserComposerAttachment {
  return {
    kind: "file",
    attachment: {
      type: "uploaded_file",
      id,
      fileName: `${id}.txt`,
      mimeType: "text/plain",
      size: 1,
      path: `/tmp/${id}.txt`,
    },
  };
}

/** A draft as typed: words, then each of its pictures and files named where it was put. */
function draftOf(name: string, parts: { word: string; isImage: boolean; named: boolean }[]) {
  const attachments = parts.map(({ isImage }, index) =>
    isImage ? image(`${name}-${index}`) : file(`${name}-${index}`),
  );
  const labels = inlineRefLabels(attachments);
  const text = parts
    .map(({ word, named: isNamed }, index) => (isNamed ? `${word} [${labels.get(index)}]` : word))
    .join(" ");
  return { text, attachments };
}

/** The words before each picture's number, with the picture that number points at. */
function named(draft: DraftInput): { word: string; id: string | null }[] {
  const byLabel = new Map(
    [...inlineRefLabels(draft.attachments)].map(([index, label]) => [
      label,
      inlineRefId(draft.attachments[index]!),
    ]),
  );
  return [...draft.text.matchAll(/(\S+) \[((?:Image|File) #\d+)\]/g)].map((match) => ({
    word: match[1]!,
    id: byLabel.get(match[2]!) ?? null,
  }));
}

const parts = array(
  record({
    word: constantFrom("fix", "xin chào", "😀", "line\nbreak", "why?"),
    isImage: boolean(),
    named: boolean(),
  }),
  { maxLength: 5 },
);

test("rule: words that come back join the words in the box, and every picture keeps its own words", () => {
  assertProperty(
    property(parts, parts, (returnedParts, currentParts) => {
      const returned = draftOf("returned", returnedParts);
      const current = draftOf("current", currentParts);
      const joined = joinDrafts(returned, current);

      expect(named(joined)).toEqual([...named(returned), ...named(current)]);
      expect(joined.attachments).toEqual([...returned.attachments, ...current.attachments]);
      const words = (draft: DraftInput) =>
        draft.text.replace(/\[[^\]]*\]/g, "").match(/\S+/g) ?? [];
      expect(words(joined)).toEqual([...words(returned), ...words(current)]);
    }),
  );
});

test("the half message stays under the one that comes back", () => {
  expect(
    joinDrafts(
      { text: "look at [Image #1]", attachments: [image("a")] },
      { text: "and [File #1]", attachments: [file("b")] },
    ),
  ).toEqual({
    text: "look at [Image #1]\n\nand [File #2]",
    attachments: [image("a"), file("b")],
  });
});
