import { describe, expect, it } from "vitest";
import { QualityChoice } from "./quality";

const NEEDED = 10_000_000;

function openVideo(speedMbit: number | null) {
  const played: string[] = [];
  const choice = new QualityChoice((state) => {
    if (state && state.playing !== played.at(-1)) played.push(state.playing);
  });
  choice.offer(NEEDED, speedMbit && speedMbit * 1_000_000);
  const measure = (mbit: number) => choice.linkMeasured(mbit * 1_000_000);
  return { choice, played, measure };
}

describe("QualityChoice", () => {
  it.each([
    [2, "small"],
    [14, "small"],
    [16, "full"],
    [null, "full"],
  ])("starts a 10 Mbit/s video on a link of %s Mbit/s with %s", (speed, playing) => {
    expect(openVideo(speed).choice.current).toEqual({ mode: "auto", playing });
  });

  it("goes down as soon as the link turns out to have little room", () => {
    const { measure, played } = openVideo(null);
    measure(12);
    expect(played).toEqual(["full", "small"]);
  });

  it("goes down once when the link falls behind, and never up", () => {
    const { measure, played } = openVideo(40);
    for (const mbit of [12, 9, 100, 5, 100]) measure(mbit);
    expect(played).toEqual(["full", "small"]);
  });

  it("keeps what the user chose, whatever the link does", () => {
    const { choice, measure } = openVideo(40);
    choice.choose("full", null);
    measure(1);
    expect(choice.current).toEqual({ mode: "full", playing: "full" });
    choice.choose("small", null);
    measure(100);
    expect(choice.current).toEqual({ mode: "small", playing: "small" });
  });

  it("looks at the link again when the user goes back to Auto", () => {
    const { choice } = openVideo(2);
    choice.choose("full", null);
    choice.choose("auto", 2_000_000);
    expect(choice.current).toEqual({ mode: "auto", playing: "small" });
    choice.choose("auto", 100_000_000);
    expect(choice.current).toEqual({ mode: "auto", playing: "full" });
  });

  it("stays with the original when the small copy does not come, until the user asks for it", () => {
    const { choice, measure } = openVideo(2);
    choice.giveUpSmall();
    measure(2);
    expect(choice.current).toEqual({ mode: "auto", playing: "full" });
    choice.choose("small", null);
    expect(choice.playing).toBe("small");
    choice.giveUpSmall();
    expect(choice.current).toEqual({ mode: "full", playing: "full" });
  });

  it("has nothing to choose without a small copy", () => {
    const { choice } = openVideo(2);
    choice.offer(null, 2_000_000);
    expect(choice.current).toBeNull();
    expect(choice.playing).toBe("full");
  });
});
