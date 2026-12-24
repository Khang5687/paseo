import { cleanup, render } from "@testing-library/react";
import {
  assert as assertProperty,
  boolean,
  constantFrom,
  integer,
  option,
  property,
  record,
} from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { ScriptLogView, type BoardScriptJob } from "./script-jobs";

void testI18n;

const START = Date.UTC(2026, 11, 24, 10);

/** Perceived brightness of a CSS colour, 0 to 1. */
function brightness(color: string): number {
  const [red, green, blue] = (color.match(/[\d.]+/g) ?? []).map(Number);
  return (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
}

function holdsWords(element: HTMLElement): boolean {
  return [...element.childNodes].some(
    (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
  );
}

interface ShownScript {
  phone: boolean;
  status: "running" | "ok" | "failed";
  estimateMs: number | undefined;
  summary: string | undefined;
  lines: readonly string[];
}

function scriptJob({ status, estimateMs, summary, lines }: ShownScript): BoardScriptJob {
  return {
    key: "job",
    item: {
      id: "job",
      kind: "script-job",
      description: "Fork build 412",
      startedAt: new Date(START).toISOString(),
      outputTail: lines,
      job: { status, estimateMs, summary, logPath: "/home/me/build.log" },
    },
  } as unknown as BoardScriptJob;
}

function expectLightWords(shown: ShownScript): void {
  const job = scriptJob(shown);
  const { container } = render(<ScriptLogView job={job} phone={shown.phone} onClose={null} />);
  const words = [...container.querySelectorAll<HTMLElement>("*")].filter(holdsWords);
  expect(words.map((element) => element.textContent)).toContain("Fork build 412");
  const dark = words.filter((element) => brightness(getComputedStyle(element).color) < 0.4);
  expect(dark.map((element) => element.textContent)).toEqual([]);
  cleanup();
}

afterEach(cleanup);

describe("a script's log on the board", () => {
  it("rule: every word of a script's log is light on the dark board", () => {
    assertProperty(
      property(
        record({
          phone: boolean(),
          status: constantFrom("running" as const, "ok" as const, "failed" as const),
          estimateMs: option(integer({ min: 1, max: 9_000_000 }), { nil: undefined }),
          summary: option(constantFrom("3 tests failed"), { nil: undefined }),
          lines: constantFrom([], ["building", "done"]),
        }),
        expectLightWords,
      ),
      { numRuns: 30 },
    );
  });
});
