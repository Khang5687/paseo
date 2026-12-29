import { describe, expect, it } from "vitest";
import { appendOwnerDrafts, OwnerDraftIntake } from "./owner-drafts";

function draft(id: string, text: string) {
  return { id, text, createdAt: "2026-12-15T00:00:00.000Z" };
}

describe("appendOwnerDrafts", () => {
  it("puts two drafts after the text already in the box, oldest first", () => {
    expect(appendOwnerDrafts("my own words\n", [draft("a", "first"), draft("b", "second")])).toBe(
      "my own words\n\nfirst\n\nsecond",
    );
  });

  it("fills an empty box with the drafts alone", () => {
    expect(appendOwnerDrafts("  \n", [draft("a", "only")])).toBe("only");
  });
});

describe("OwnerDraftIntake", () => {
  it("hands each draft out once while the snapshot still carries it", () => {
    const intake = new OwnerDraftIntake();
    expect(intake.claim("s:a", [draft("1", "one")]).map((d) => d.id)).toEqual(["1"]);
    // The same snapshot again, or a later one with a second draft: only the new draft comes out.
    expect(intake.claim("s:a", [draft("1", "one")])).toEqual([]);
    expect(intake.claim("s:a", [draft("1", "one"), draft("2", "two")]).map((d) => d.id)).toEqual([
      "2",
    ]);
  });

  it("keeps both drafts that arrive together before the box is filled", () => {
    const intake = new OwnerDraftIntake();
    expect(intake.claim("s:a", [draft("1", "one"), draft("2", "two")]).map((d) => d.text)).toEqual([
      "one",
      "two",
    ]);
  });

  it("forgets a draft once the snapshot drops it", () => {
    const intake = new OwnerDraftIntake();
    intake.claim("s:a", [draft("1", "one")]);
    expect(intake.claim("s:a", undefined)).toEqual([]);
    // An id the daemon hands out again after it was taken is a new draft.
    expect(intake.claim("s:a", [draft("1", "again")]).map((d) => d.text)).toEqual(["again"]);
  });

  it("offers released drafts again, and keeps chats apart", () => {
    const intake = new OwnerDraftIntake();
    intake.claim("s:a", [draft("1", "one")]);
    expect(intake.claim("s:b", [draft("1", "one")]).map((d) => d.id)).toEqual(["1"]);
    intake.release("s:a", ["1"]);
    expect(intake.claim("s:a", [draft("1", "one")]).map((d) => d.id)).toEqual(["1"]);
  });
});
