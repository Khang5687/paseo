import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import {
  assert as assertProperty,
  asyncProperty,
  base64String,
  boolean,
  constantFrom,
  integer,
  record,
  uniqueArray,
} from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";

import { buildAgentPrompt, splitInlineRefNotes } from "./prompt-attachments.js";
import { saveInlineImages } from "./prompt-image-files.js";

const tempDirs: string[] = [];

function makePaseoHome(): string {
  const root = createTempDirSync("prompt-image-files-", { cleanup: "manual" });
  tempDirs.push(root);
  return root;
}

const png = Buffer.from("png-bytes").toString("base64");

it("rule: the agent is told where each picture I paste is saved, by the number I see on it", async () => {
  const pictures = uniqueArray(
    record({
      number: integer({ min: 1, max: 20 }),
      data: base64String({ minLength: 4, maxLength: 40 }),
      mimeType: constantFrom("image/png", "image/jpeg", "image/webp"),
    }),
    { selector: ({ number }) => number, minLength: 1, maxLength: 5 },
  );
  await assertProperty(
    asyncProperty(pictures, boolean(), async (pasted, numbered) => {
      const paseoHome = makePaseoHome();
      const images = pasted.map(({ data, mimeType }) => ({ data, mimeType }));
      // An app that sends no numbers leaves them in order.
      const seen = pasted.map(({ number }, index) => (numbered ? number : index + 1));
      const refs = numbered
        ? seen.map((number, imageIndex) => ({ label: `Image #${number}`, imageIndex }))
        : undefined;
      const saved = await saveInlineImages(paseoHome, images, refs);
      const paths = saved?.map(({ path }) => path);
      const prompt = buildAgentPrompt("Look", images, undefined, refs, paths);

      const told = JSON.stringify(prompt);
      for (const [index, number] of seen.entries()) {
        const [, path] = /"\[Image #\d+\]: ([^"]+)"/.exec(
          told.slice(told.indexOf(`"[Image #${number}]: `)),
        ) ?? [undefined, "nowhere"];
        expect(dirname(dirname(path))).toBe(join(paseoHome, "uploads"));
        expect(basename(path)).toBe(`image-${number}${extname(path)}`);
        expect(readFileSync(path)).toEqual(Buffer.from(images[index].data, "base64"));
      }
      removeTempDirSync(paseoHome);
    }),
  );
  tempDirs.length = 0;
});

describe("saveInlineImages", () => {
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) removeTempDirSync(dir);
  });

  it("writes each pasted picture as image-<N>.<ext> in today's upload folder", async () => {
    const paseoHome = makePaseoHome();

    const saved = await saveInlineImages(
      paseoHome,
      [
        { data: png, mimeType: "image/png" },
        { data: png, mimeType: "image/jpeg" },
      ],
      [{ label: "Image #4", imageIndex: 1 }],
    );
    const paths = saved?.map((image) => image.path);

    expect(paths?.map((path) => basename(path))).toEqual(["image-1.png", "image-4.jpg"]);
    expect(saved?.map((image) => [image.fileName, image.role, image.size])).toEqual([
      ["image-1.png", "image", 9],
      ["image-4.jpg", "image", 9],
    ]);
    expect(dirname(paths![0])).toMatch(/uploads\/\d{4}-\d{2}-\d{2}$/);
    expect(readFileSync(paths![0], "utf8")).toBe("png-bytes");
  });

  it("numbers a name another message already used that day", async () => {
    const paseoHome = makePaseoHome();
    const image = { data: png, mimeType: "image/png" };

    const first = (await saveInlineImages(paseoHome, [image], undefined))![0]!.path;
    const second = (await saveInlineImages(paseoHome, [image], undefined))![0]!.path;

    expect(basename(first)).toBe("image-1.png");
    expect(basename(second)).toBe("image-1-2.png");
    expect(existsSync(first)).toBe(true);
    expect(readdirSync(dirname(first))).toHaveLength(2);
  });

  it("writes nothing for a message without pictures", async () => {
    const paseoHome = makePaseoHome();

    await expect(saveInlineImages(paseoHome, [], undefined)).resolves.toBeUndefined();
    expect(existsSync(join(paseoHome, "uploads"))).toBe(false);
  });
});

describe("image path notes", () => {
  it("names the saved path in each picture's note, labeled or not", () => {
    const prompt = buildAgentPrompt(
      "Look at [Image #3]",
      [
        { data: "a", mimeType: "image/png" },
        { data: "b", mimeType: "image/png" },
      ],
      undefined,
      [{ label: "Image #3", imageIndex: 0 }],
      [
        "/home/u/.paseo/uploads/2026-11-25/image-3.png",
        "/home/u/.paseo/uploads/2026-11-25/image-2.png",
      ],
    );

    expect(prompt).toEqual([
      {
        type: "text",
        text: "Look at [Image #3]",
        placeholders: ["[Image #3]"],
      },
      {
        type: "text",
        mimeType: "text/plain",
        text: "[Image #3]: /home/u/.paseo/uploads/2026-11-25/image-3.png",
      },
      { type: "image", data: "a", mimeType: "image/png" },
      {
        type: "text",
        mimeType: "text/plain",
        text: "[Image #2]: /home/u/.paseo/uploads/2026-11-25/image-2.png",
      },
      { type: "image", data: "b", mimeType: "image/png" },
    ]);
  });

  it("drops the path notes from replayed history and keeps what the user typed", () => {
    const replayed = [
      "Save [Image #1] into the project",
      "[Image #1]: /home/u/.paseo/uploads/2026-11-25/image-1.png",
      "[Image #2]:",
    ].join("\n\n");

    expect(splitInlineRefNotes(replayed).text).toBe("Save [Image #1] into the project");
  });
});
