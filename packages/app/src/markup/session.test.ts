import { beforeEach, describe, expect, it } from "vitest";
import { claimShowMe, forgetShowMe, noteShowMeAsked, useMarkUpSession } from "./session";

beforeEach(() => useMarkUpSession.setState({ request: null, showMeAskedAt: {} }));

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
