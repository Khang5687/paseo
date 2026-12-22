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
} from "./session";

beforeEach(() => useMarkUpSession.setState({ request: null, showMeAskedAt: {}, padDrafts: {} }));

describe("a drawing left unsent on the board's pad", () => {
  const pad = { serverId: "s", agentId: "a", reply: "Done: ![shot](one.png)" };
  const pinned = (note: string): EditHistory => {
    const pin: PinMark = {
      kind: "pin",
      color: "#ef4444",
      number: 1,
      at: { x: 10, y: 10 },
      radius: 13,
      note,
    };
    return commitEdit(startHistory(), { rotation: 0, crop: null, marks: [pin] });
  };

  it("comes back with its undo steps on the same chat and picture", () => {
    const drawing = pinned("too small");
    keepPadDrawing(pad, "picture", drawing);
    expect(readPadDraft({ ...pad })).toMatchObject({
      page: "picture",
      drawings: { picture: drawing },
    });
    expect(readPadDraft({ ...pad, agentId: "b" }).drawings).toEqual({});
  });

  it("opens on the page drawn on last and keeps the other page's drawing", () => {
    keepPadDrawing(pad, "picture", pinned("picture"));
    keepPadDrawing(pad, "blank", pinned("sketch"));
    expect(readPadDraft(pad)).toMatchObject({
      page: "blank",
      drawings: { picture: pinned("picture"), blank: pinned("sketch") },
    });
    // An empty white page does not hide the drawing on the picture.
    keepPadDrawing(pad, "blank", startHistory());
    expect(readPadDraft(pad).page).toBe("picture");
  });

  it("does not put an old picture's marks on a new picture, but keeps the white page", () => {
    keepPadDrawing(pad, "blank", pinned("sketch"));
    keepPadDrawing(pad, "picture", pinned("old picture"));
    const next = { ...pad, reply: "Fixed: ![shot](two.png)" };
    expect(readPadDraft(next)).toEqual({ page: "blank", drawings: { blank: pinned("sketch") } });
  });

  it("is gone once it was sent, or every mark was undone", () => {
    keepPadDrawing(pad, "picture", pinned("sent"));
    forgetPadDrawing(pad, "picture");
    expect(readPadDraft(pad).drawings).toEqual({});
    keepPadDrawing(pad, "picture", pinned("undone"));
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
