import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  oneof,
  record as shape,
  stringMatching,
} from "fast-check";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { MarkdownRenderer } from "./renderer";

void i18n;

let root: Root;
let container: HTMLDivElement;
const toast = { show: () => () => {}, copied: () => {}, error: () => {} };
const queryClient = new QueryClient();

beforeEach(async () => {
  await preloadMarkdownParser();
  container = document.createElement("div");
  // The chat's own rule for words that are too long.
  container.style.overflowWrap = "anywhere";
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
});

/** The width the text takes on one line. */
function widthOnOneLine(element: HTMLElement): number {
  const ruler = document.createElement("span");
  const { font, letterSpacing } = getComputedStyle(element);
  Object.assign(ruler.style, { font, letterSpacing, position: "absolute", whiteSpace: "nowrap" });
  ruler.textContent = element.textContent;
  document.body.append(ruler);
  const { width } = ruler.getBoundingClientRect();
  ruler.remove();
  return width;
}

function roomFor(element: HTMLElement): number {
  const cell = element.closest<HTMLElement>("td, th")!;
  const { paddingLeft, paddingRight } = getComputedStyle(cell);
  return cell.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
}

async function showTable(rows: string[][], width: number) {
  container.style.width = `${width}px`;
  const columns = rows[0].length;
  const lines = [rows[0], Array.from({ length: columns }, () => "---"), ...rows.slice(1)];
  const text = lines.map((cells) => `| ${cells.join(" | ")} |`).join("\n");
  flushSync(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ToastApiProvider api={toast}>
          <MarkdownRenderer key={text} text={text} />
        </ToastApiProvider>
      </QueryClientProvider>,
    );
  });
  await expect.poll(() => container.querySelectorAll("td, th").length).toBe(columns * rows.length);
}

const name = stringMatching(/^[a-z]{3,12}(-[a-z]{3,12}){0,4}$/);
const link = name.map((text) => `[${text}](https://example.com/${text})`);
const prose = array(constantFrom("the", "daemon", "restarts", "every", "night", "at", "four"), {
  minLength: 1,
  maxLength: 20,
}).map((words) => words.join(" "));
const tables = shape({
  columns: integer({ min: 1, max: 5 }),
  cells: array(oneof(link, prose), { minLength: 10, maxLength: 10 }),
});

it("rule: no column of a table is squeezed to a few letters or a word a line, however narrow the chat", async () => {
  await assertProperty(
    asyncProperty(tables, integer({ min: 320, max: 1700 }), async ({ columns, cells }, width) => {
      await showTable([cells.slice(0, columns), cells.slice(columns, columns * 2)], width);
      for (const cell of container.querySelectorAll<HTMLElement>("td, th")) {
        const text = cell.querySelector("a") ?? cell;
        expect(roomFor(cell)).toBeGreaterThanOrEqual(Math.min(120, widthOnOneLine(text)) - 1);
      }
    }),
    { numRuns: 25 },
  );
});

it("keeps a pull request link and its long descriptions readable on a phone", async () => {
  const long = "What this one changes, in words that go on for a while and take the room.";
  await showTable(
    [
      ["Change", "What", "Why"],
      ["[feat-settle-workspace](https://example.com/7)", long, long],
    ],
    358,
  );
  for (const cell of container.querySelectorAll<HTMLElement>("td")) {
    expect(roomFor(cell)).toBeGreaterThanOrEqual(119);
  }
});

it("leaves a table of short values as narrow as they are", async () => {
  await showTable(
    [
      ["A", "B", "C", "D", "E"],
      ["1", "2", "3", "4", "5"],
    ],
    320,
  );
  const wrapper = container.querySelector("table")!.parentElement!;
  expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth);
});

const tableBox = () => container.querySelector("table")!.parentElement!;

/** Which edges of the table fade, read from what the browser draws. */
function fadedEdges(): string[] {
  const { maskImage } = getComputedStyle(tableBox());
  const clear = "rgba(0, 0, 0, 0)";
  return [
    ...(maskImage.startsWith(`linear-gradient(to right, ${clear}`) ? ["left"] : []),
    ...(maskImage.endsWith(`${clear})`) ? ["right"] : []),
  ];
}

/** Which edges have more of the table past them. */
function cutEdges(): string[] {
  const box = tableBox().getBoundingClientRect();
  const cells = [...container.querySelectorAll("td, th")].map((cell) =>
    cell.getBoundingClientRect(),
  );
  return [
    ...(Math.min(...cells.map((cell) => cell.left)) < box.left - 1.5 ? ["left"] : []),
    ...(Math.max(...cells.map((cell) => cell.right)) > box.right + 1.5 ? ["right"] : []),
  ];
}

const nextFrames = async () => {
  for (let frame = 0; frame < 2; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
};

it("rule: a table fades at each edge that has more columns past it, and only there", async () => {
  await assertProperty(
    asyncProperty(
      tables,
      integer({ min: 320, max: 1700 }),
      array(integer({ min: 0, max: 100 }), { maxLength: 4 }),
      async ({ columns, cells }, width, stops) => {
        await showTable([cells.slice(0, columns), cells.slice(columns, columns * 2)], width);
        await nextFrames();
        expect(fadedEdges()).toEqual(cutEdges());
        const box = tableBox();
        for (const stop of [...stops, 100, 0]) {
          box.scrollLeft = ((box.scrollWidth - box.clientWidth) * stop) / 100;
          await nextFrames();
          expect(fadedEdges()).toEqual(cutEdges());
        }
      },
    ),
    { numRuns: 25 },
  );
});

it("fades a phone table that is cut between two columns, and still takes a tap there", async () => {
  await showTable(
    [
      ["Part", "State", "Where", "What it does", "Pull request"],
      ["Harbor lights", "on", "docs/lights.md", "Turns the lights on at dusk", "#4711"],
    ],
    358,
  );
  await nextFrames();
  expect(fadedEdges()).toEqual(["right"]);
  const box = tableBox().getBoundingClientRect();
  expect(document.elementFromPoint(box.right - 4, box.top + 20)?.closest("table")).toBe(
    container.querySelector("table"),
  );
  tableBox().scrollLeft = 10_000;
  await nextFrames();
  expect(fadedEdges()).toEqual(["left"]);
});
