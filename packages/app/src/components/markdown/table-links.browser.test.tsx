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

/** The width the longest word of a link takes when nothing breaks it. */
function longestWord(link: HTMLElement): number {
  const ruler = document.createElement("span");
  const { font, letterSpacing } = getComputedStyle(link);
  Object.assign(ruler.style, { font, letterSpacing, position: "absolute", whiteSpace: "nowrap" });
  document.body.append(ruler);
  const widths = link.textContent!.split(" ").map((word) => {
    ruler.textContent = word;
    return ruler.getBoundingClientRect().width;
  });
  ruler.remove();
  return Math.max(...widths);
}

function roomFor(link: HTMLElement): number {
  const cell = link.closest<HTMLElement>("td, th")!;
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

it("rule: a link in a table is not squeezed to a few letters a line, however narrow the chat", async () => {
  await assertProperty(
    asyncProperty(tables, integer({ min: 320, max: 1700 }), async ({ columns, cells }, width) => {
      await showTable([cells.slice(0, columns), cells.slice(columns, columns * 2)], width);
      for (const anchor of container.querySelectorAll<HTMLElement>("td a, th a")) {
        const enough = Math.min(120, longestWord(anchor));
        expect(roomFor(anchor)).toBeGreaterThanOrEqual(enough - 1);
      }
    }),
    { numRuns: 25 },
  );
});

it("keeps a pull request link whole beside a long description", async () => {
  const long = "What this one changes, in words that go on for a while and take the room.";
  await showTable(
    [
      ["Change", "What", "Why"],
      ["[feat-settle-workspace](https://example.com/7)", long, long],
    ],
    358,
  );
  const anchor = container.querySelector<HTMLElement>("td a")!;
  expect(roomFor(anchor)).toBeGreaterThanOrEqual(119);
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
