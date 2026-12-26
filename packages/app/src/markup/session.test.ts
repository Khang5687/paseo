import { array, assert as assertProperty, constantFrom, property, record } from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import {
  commitEdit,
  startHistory,
  type EditHistory,
  type PinMark,
} from "@/composer/photo-editor/model";
import {
  claimShowMe,
  forgetPadDrawing,
  forgetShowMe,
  keepPadDrawing,
  noteShowMeAsked,
  readPadDraft,
  useMarkUpSession,
  type PadPage,
} from "./session";

beforeEach(() => useMarkUpSession.setState({ request: null, showMeAskedAt: {}, padDrafts: {} }));

function drawingWith(note: string): EditHistory {
  const pin: PinMark = {
    kind: "pin",
    color: "#ef4444",
    number: 1,
    at: { x: 10, y: 10 },
    radius: 13,
    note,
  };
  return commitEdit(startHistory(), { rotation: 0, crop: null, marks: [pin] });
}

const padSteps = array(
  record({
    chat: constantFrom("a", "b"),
    page: constantFrom<PadPage>("picture", "blank"),
    what: constantFrom("draws", "undoes it all", "sends", "gets a new reply"),
    note: constantFrom("too small", "wrong color", "Đẹp"),
  }),
  { minLength: 1, maxLength: 10 },
);

it("rule: a drawing left unsent on the pad is there when he comes back, until he sends it", () => {
  assertProperty(
    property(padSteps, (steps) => {
      useMarkUpSession.setState({ request: null, showMeAskedAt: {}, padDrafts: {} });
      const replies = { a: 1, b: 1 };
      const left = new Map<string, EditHistory>();
      const pad = (chat: "a" | "b") => ({
        serverId: "s",
        agentId: chat,
        reply: `Done: ![shot](${replies[chat]}.png)`,
      });
      for (const { chat, page, what, note } of steps) {
        const key = `${chat} ${page}`;
        if (what === "draws") {
          const drawing = drawingWith(note);
          keepPadDrawing(pad(chat), page, drawing);
          left.set(key, drawing);
        } else if (what === "gets a new reply") {
          // The new reply has a picture of its own; the white page is still his.
          replies[chat] += 1;
          left.delete(`${chat} picture`);
        } else {
          if (what === "sends") forgetPadDrawing(pad(chat), page);
          else keepPadDrawing(pad(chat), page, startHistory());
          left.delete(key);
        }
        const drawings = (of: "a" | "b") => readPadDraft(pad(of)).drawings;
        for (const of of ["a", "b"] as const) {
          expect(drawings(of).picture).toEqual(left.get(`${of} picture`));
          expect(drawings(of).blank).toEqual(left.get(`${of} blank`));
        }
      }
    }),
  );
});

describe("a drawing left unsent on the board's pad", () => {
  const pad = { serverId: "s", agentId: "a", reply: "Done: ![shot](one.png)" };

  it("comes back with its undo steps on the same chat and picture", () => {
    const drawing = drawingWith("too small");
    keepPadDrawing(pad, "picture", drawing);
    expect(readPadDraft({ ...pad })).toMatchObject({
      page: "picture",
      drawings: { picture: drawing },
    });
    expect(readPadDraft({ ...pad, agentId: "b" }).drawings).toEqual({});
  });

  it("opens on the page drawn on last and keeps the other page's drawing", () => {
    keepPadDrawing(pad, "picture", drawingWith("picture"));
    keepPadDrawing(pad, "blank", drawingWith("sketch"));
    expect(readPadDraft(pad)).toMatchObject({
      page: "blank",
      drawings: { picture: drawingWith("picture"), blank: drawingWith("sketch") },
    });
    // An empty white page does not hide the drawing on the picture.
    keepPadDrawing(pad, "blank", startHistory());
    expect(readPadDraft(pad).page).toBe("picture");
  });

  it("does not put an old picture's marks on a new picture, but keeps the white page", () => {
    keepPadDrawing(pad, "blank", drawingWith("sketch"));
    keepPadDrawing(pad, "picture", drawingWith("old picture"));
    const next = { ...pad, reply: "Fixed: ![shot](two.png)" };
    expect(readPadDraft(next)).toEqual({
      page: "blank",
      drawings: { blank: drawingWith("sketch") },
    });
  });

  it("is gone once it was sent, or every mark was undone", () => {
    keepPadDrawing(pad, "picture", drawingWith("sent"));
    forgetPadDrawing(pad, "picture");
    expect(readPadDraft(pad).drawings).toEqual({});
    keepPadDrawing(pad, "picture", drawingWith("undone"));
    keepPadDrawing(pad, "picture", startHistory());
    expect(useMarkUpSession.getState().padDrafts).toEqual({});
  });
});

describe("Show me", () => {
  it("opens the first picture posted after the ask, once", () => {
    noteShowMeAsked("s", "a", 1_000);
    expect(claimShowMe("s", "a", 900)).toBe(false);
    expect(claimShowMe("s", "b", 2_000)).toBe(false);
    expect(claimShowMe("s", "a", 2_000)).toBe(true);
    expect(claimShowMe("s", "a", 3_000)).toBe(false);
  });

  it("opens nothing after a failed ask is forgotten", () => {
    noteShowMeAsked("s", "a", 1_000);
    forgetShowMe("s", "a");
    expect(claimShowMe("s", "a", 2_000)).toBe(false);
  });
});
