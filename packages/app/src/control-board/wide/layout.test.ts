import { describe, expect, test } from "vitest";
import { HEAD_HEIGHT, hasStreetRoom, listWidth, streetWindow } from "./layout";

describe("the wide board's sizes", () => {
  test("the list gives an upright iPad's chat some of its width", () => {
    expect(listWidth(1180)).toBe(336);
    expect(listWidth(820)).toBe(268);
  });

  test("the street is a quarter of the window, within its bounds", () => {
    expect(streetWindow("rest", 820).height).toBe(205);
    expect(streetWindow("rest", 560).height).toBe(150);
    expect(streetWindow("rest", 1600).height).toBe(320);
  });

  test("while he types only the slice behind the name is left, and the page keeps its size", () => {
    const rest = streetWindow("rest", 820);
    const typing = streetWindow("typing", 820);
    expect(typing.height).toBe(HEAD_HEIGHT);
    expect(typing.fit.page?.height).toBe(rest.fit.page?.height);
  });

  test("the big street fills what there is", () => {
    expect(streetWindow("big", 820)).toMatchObject({ height: null, fit: { page: null } });
  });

  test("a low window has no street", () => {
    expect(hasStreetRoom(744)).toBe(true);
    expect(hasStreetRoom(540)).toBe(false);
  });
});
