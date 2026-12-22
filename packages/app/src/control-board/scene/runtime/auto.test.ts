import { describe, expect, it } from "vitest";
import { AutoLevel, type AutoNews } from "./auto.js";

const TARGETS = { low: 60, medium: 60, high: 60 };

/** Runs a device for some seconds: `gapMs` between frames at each level, `idleMs` with nothing drawn. */
function device(auto: AutoLevel, gapMs: Record<"low" | "medium" | "high", number>, idleMs = 16.7) {
  let now = 0;
  return (seconds: number): AutoNews[] => {
    const news: AutoNews[] = [];
    const end = now + seconds * 1000;
    while (now < end) {
      const gap = gapMs[auto.level];
      now += gap;
      const said = auto.frame(now, gap, gap);
      const after = said && "probe" in said ? auto.probed(now, idleMs, said.fps) : said;
      if (after) news.push(after);
    }
    return news;
  };
}

describe("AutoLevel", () => {
  it("moves up to High on a device that keeps up", () => {
    const auto = new AutoLevel(TARGETS);
    device(auto, { low: 16.7, medium: 16.7, high: 16.7 })(20);
    expect(auto.level).toBe("high");
  });

  it("goes back from a High it cannot hold, and waits before it tries again", () => {
    const auto = new AutoLevel(TARGETS);
    const run = device(auto, { low: 16.7, medium: 16.7, high: 30 });
    const moves = run(60).flatMap((news) => ("to" in news ? [news.to] : []));
    expect(moves).toEqual(["high", "medium"]);
    expect(auto.level).toBe("medium");
  });

  it("asks to turn the street off once, when Low is too slow as well", () => {
    const auto = new AutoLevel(TARGETS);
    const news = device(auto, { low: 60, medium: 80, high: 100 })(120);
    expect(auto.level).toBe("low");
    expect(news.filter((entry) => "advise" in entry)).toHaveLength(1);
  });

  it("keeps its level when the system itself caps the screen at 30", () => {
    const auto = new AutoLevel(TARGETS);
    const news = device(auto, { low: 33.4, medium: 33.4, high: 33.4 }, 33.4)(60);
    expect(auto.level).toBe("medium");
    expect(news).toEqual([{ cap: 30 }]);
  });
});
