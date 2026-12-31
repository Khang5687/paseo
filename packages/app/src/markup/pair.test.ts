import { describe, expect, it } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import type { ViewportSize } from "@/components/zoomable-viewport/geometry";
import {
  findNamedPair,
  findPicturePair,
  isSameShape,
  pictureToMarkUp,
  recentShots,
  type ReplyPicture,
} from "./pair";
import type { MarkedPhoto } from "./store";

const HOUR = 60 * 60 * 1000;
const POSTED_AT = 100 * HOUR;
const PHONE: ViewportSize = { width: 1080, height: 2376 };
const WIDE: ViewportSize = { width: 1600, height: 900 };

function shot(id: string, hoursBefore: number, more: Partial<MarkedPhoto> = {}): MarkedPhoto {
  return {
    photo: { id, storageKey: id } as AttachmentMetadata,
    numbered: [],
    markedAt: 0,
    sent: { serverId: "s", agentId: "a", at: POSTED_AT - hoursBefore * HOUR },
    ...more,
  };
}

/** Looks the pair of `url` up as a tap does, with your shots as kept on the device. */
function look(input: {
  url: string;
  pictures?: ReplyPicture[];
  shots?: MarkedPhoto[];
  sizes: Record<string, ViewportSize>;
}) {
  const photos = Object.fromEntries((input.shots ?? []).map((marked) => [marked.photo.id, marked]));
  return findPicturePair({
    url: input.url,
    pictures: input.pictures ?? [{ url: input.url, alt: "The new page" }],
    shots: recentShots(photos, { serverId: "s", agentId: "a", at: POSTED_AT }),
    measure: async (url) => {
      const size = input.sizes[url];
      if (!size) throw new Error("gone");
      return size;
    },
    locate: async (photo) => photo.storageKey,
  });
}

describe("a pair the agent named", () => {
  const pair: ReplyPicture[] = [
    { url: "a", alt: "Before" },
    { url: "x", alt: "A chart" },
    { url: "b", alt: "after" },
  ];

  it("is found from either picture, and not from another one", () => {
    expect(findNamedPair(pair, "a")).toEqual({ before: "a", after: "b" });
    expect(findNamedPair(pair, "b")).toEqual({ before: "a", after: "b" });
    expect(findNamedPair(pair, "x")).toBeNull();
    expect(findNamedPair(pair.toReversed(), "a")).toEqual({ before: "a", after: "b" });
  });

  it("goes by topic when there are several", () => {
    const several = [
      { url: "cart1", alt: "Before: Cart" },
      { url: "menu1", alt: "Before: menu" },
      { url: "cart2", alt: "AFTER:cart " },
      { url: "menu2", alt: "After: menu" },
    ];
    expect(findNamedPair(several, "cart2")).toEqual({ before: "cart1", after: "cart2" });
    expect(findNamedPair(several, "menu1")).toEqual({ before: "menu1", after: "menu2" });
  });

  it("takes names that come twice only when each After is right behind its Before", () => {
    const reply = (...names: string[]) =>
      names.map((name) => ({ url: name, alt: name.replace(/\d/, "") }));
    const inTurn = reply("Before1", "After1", "Before2", "After2");
    expect(findNamedPair(inTurn, "Before2")).toEqual({ before: "Before2", after: "After2" });
    expect(findNamedPair(inTurn, "After1")).toEqual({ before: "Before1", after: "After1" });
    for (const unclear of [
      reply("Before1", "Before2", "After1", "After2"),
      reply("After1", "Before1", "After2", "Before2"),
      reply("Before1", "After1", "After2"),
    ]) {
      for (const { url } of unclear) expect(findNamedPair(unclear, url)).toBeNull();
    }
  });

  it("never pairs across a picture that does not show", () => {
    const pictures = [
      { url: "a1", alt: "Before" },
      { url: null, alt: "After" },
      { url: null, alt: "Before" },
      { url: "b2", alt: "After" },
    ];
    expect(findNamedPair(pictures, "a1")).toBeNull();
    expect(findNamedPair(pictures, "b2")).toBeNull();
  });

  it("needs both halves, two pictures, and a name that says no more than before or after", () => {
    expect(findNamedPair([{ url: "a", alt: "Before" }], "a")).toBeNull();
    expect(
      findNamedPair(
        [
          { url: "a", alt: "Before: cart" },
          { url: "b", alt: "After: menu" },
        ],
        "a",
      ),
    ).toBeNull();
    expect(
      findNamedPair(
        [
          { url: "a", alt: "Before" },
          { url: "a", alt: "After" },
        ],
        "a",
      ),
    ).toBeNull();
    expect(
      findNamedPair(
        [
          { url: "a", alt: "Before you go" },
          { url: "b", alt: "After" },
        ],
        "b",
      ),
    ).toBeNull();
  });

  it("wins over your shot, says when shapes differ, and is none when a file is gone", async () => {
    const sizes = { a: PHONE, b: WIDE, mine: WIDE };
    const found = await look({ url: "b", pictures: pair, shots: [shot("mine", 1)], sizes });
    expect(found).toMatchObject({ before: { url: "a" }, shotSentAt: null, sameShape: false });
    expect(await look({ url: "b", pictures: pair, sizes: { b: WIDE } })).toBeNull();
  });
});

describe("your marked shot and the agent's new picture", () => {
  it("pair when the shape is the same, whatever the pixel size", async () => {
    const found = await look({
      url: "new",
      shots: [shot("mine", 2)],
      sizes: { new: { width: 360, height: 792 }, mine: PHONE },
    });
    expect(found).toEqual({
      before: { url: "mine", size: PHONE },
      after: { url: "new", size: { width: 360, height: 792 } },
      shotSentAt: POSTED_AT - 2 * HOUR,
      sameShape: true,
    });
  });

  it("never pair with a shot of another shape, and take the newest that fits", async () => {
    const sizes = { new: PHONE, wide: WIDE, fits: PHONE, older: PHONE };
    expect(await look({ url: "new", shots: [shot("wide", 1)], sizes })).toBeNull();
    const shots = [shot("older", 5), shot("wide", 1), shot("fits", 3), shot("deleted", 2)];
    expect((await look({ url: "new", shots, sizes }))?.before.url).toBe("fits");
  });

  it("never pair with an old shot, a later one, a sketch, an unsent one or another chat's", async () => {
    const elsewhere = { serverId: "s", agentId: "b", at: POSTED_AT - HOUR };
    const sizes = { new: PHONE, mine: PHONE };
    for (const wrong of [
      shot("mine", 24.1),
      shot("mine", -1),
      shot("mine", 1, { sketch: true }),
      shot("mine", 1, { sent: undefined }),
      shot("mine", 1, { sent: elsewhere }),
    ]) {
      expect(await look({ url: "new", shots: [wrong], sizes })).toBeNull();
    }
    expect(await look({ url: "new", shots: [shot("mine", 24)], sizes })).not.toBeNull();
  });

  it("never take a picture the agent calls Before for the result", async () => {
    const pictures = [{ url: "new", alt: "Before" }];
    const sizes = { new: PHONE, mine: PHONE };
    expect(await look({ url: "new", pictures, shots: [shot("mine", 1)], sizes })).toBeNull();
  });
});

it("calls shapes the same within 1%", () => {
  expect(isSameShape(PHONE, { width: 1080, height: 2399 })).toBe(true);
  expect(isSameShape(PHONE, { width: 1080, height: 2410 })).toBe(false);
  expect(isSameShape(PHONE, { width: 2376, height: 1080 })).toBe(false);
});

describe("the picture to mark up unasked", () => {
  it("is the result, not the before next to it, and never one from the web", () => {
    const before = { url: "a", alt: "Before" };
    const web = { url: "https://example.com/x.png", alt: "A chart" };
    expect(pictureToMarkUp([before, web, { url: "b", alt: "After" }])).toBe("b");
    // The after is still on its way.
    expect(pictureToMarkUp([before, { url: null, alt: "After" }])).toBeNull();
    expect(pictureToMarkUp([before])).toBe("a");
  });
});
