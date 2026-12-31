import { describe, expect, it } from "vitest";
import { MediaAddressBook } from "./address-book";
import { answerMediaRequest, type MediaFile } from "./answer";

const BYTES = Uint8Array.from({ length: 100 }, (_, index) => index);

const file: MediaFile = {
  size: BYTES.byteLength,
  mimeType: "video/mp4",
  version: "10:20 é",
  async *stream(start, end) {
    yield BYTES.subarray(start, end);
  },
};

async function ask(
  range: string | null,
  { method = "GET", ifRange = null }: { method?: string; ifRange?: string | null } = {},
) {
  const { status, headers, body } = answerMediaRequest(file, { method, range, ifRange });
  const bytes: number[] = [];
  if (body) for await (const chunk of body) bytes.push(...chunk);
  return { status, headers, bytes };
}

describe("answerMediaRequest", () => {
  it("answers the whole file and says that parts work", async () => {
    const answer = await ask(null);
    expect(answer.status).toBe(200);
    expect(answer.headers).toMatchObject({
      "accept-ranges": "bytes",
      "content-length": "100",
      "content-type": "video/mp4",
    });
    expect(answer.bytes).toEqual([...BYTES]);
  });

  it.each([
    ["bytes=0-", 0, 99],
    ["bytes=0-1", 0, 1],
    ["bytes=40-59", 40, 59],
    ["bytes=90-5000", 90, 99],
    ["bytes=-10", 90, 99],
    ["bytes=-5000", 0, 99],
  ])("answers %s with that part", async (range, first, last) => {
    const answer = await ask(range);
    expect(answer.status).toBe(206);
    expect(answer.headers).toMatchObject({
      "content-range": `bytes ${first}-${last}/100`,
      "content-length": String(last - first + 1),
    });
    expect(answer.bytes).toEqual([...BYTES.subarray(first, last + 1)]);
  });

  it.each(["bytes=100-", "bytes=-0"])("refuses %s, which holds no byte", async (range) => {
    const answer = await ask(range);
    expect(answer.status).toBe(416);
    expect(answer.headers["content-range"]).toBe("bytes */100");
  });

  it.each(["bytes=0-1,5-6", "items=0-1", "bytes=9-3", "bytes=-"])(
    "ignores %s and answers the whole file",
    async (range) => expect((await ask(range)).status).toBe(200),
  );

  it("answers a part only while it is the version the player holds", async () => {
    const { etag } = (await ask(null)).headers;
    expect(etag).toMatch(/^"[\x21-\x7e]+"$/);
    expect((await ask("bytes=10-", { ifRange: etag })).status).toBe(206);
    expect((await ask("bytes=10-", { ifRange: '"older"' })).status).toBe(200);
  });

  it.each(["text/html", "image/svg+xml", "video/mp4\r\nx-evil: 1"])(
    "never serves a file as %j",
    (mimeType) => {
      const request = { method: "GET", range: null, ifRange: null };
      const { headers } = answerMediaRequest({ ...file, mimeType }, request);
      expect(headers["content-type"]).toBe("application/octet-stream");
    },
  );

  it("answers HEAD without a body and refuses other methods", async () => {
    const head = await ask(null, { method: "HEAD" });
    expect([head.status, head.headers["content-length"], head.bytes]).toEqual([200, "100", []]);
    expect((await ask(null, { method: "POST" })).status).toBe(405);
  });
});

describe("MediaAddressBook", () => {
  it("opens a file only under its own key, only by its name, and only until it is closed", async () => {
    const book = new MediaAddressBook();
    const key = book.add((name) => (name === "media.mp4" ? file : null));
    const other = book.add(() => null);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(key).not.toBe(other);
    expect(await book.find(`${key}/media.mp4`)).toBe(file);
    for (const path of ["", "/", "media.mp4", key, `${key}/`, `${key}/x`, `${other}/media.mp4`]) {
      expect(await book.find(path)).toBeNull();
    }
    book.remove(key);
    expect(await book.find(`${key}/media.mp4`)).toBeNull();
    expect(answerMediaRequest(null, { method: "GET", range: null, ifRange: null }).status).toBe(
      404,
    );
  });
});
