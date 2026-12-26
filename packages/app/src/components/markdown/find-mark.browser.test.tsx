import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { MarkdownRenderer } from "./renderer";

let root: Root;
let container: HTMLDivElement;

const toast = { show: () => () => {}, copied: () => {}, error: () => {} };
const queryClient = new QueryClient();
const DESK_MARK = { text: "desk", anyAccent: false, opacity: 1 };
const TEXT = "Close the libredesk ticket, run `desk --sync`, and see == notes ==.";

function render(node: React.ReactNode) {
  flushSync(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ToastApiProvider api={toast}>{node}</ToastApiProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  await preloadMarkdownParser();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
});

it("marks the searched word inside a word, and never inside code", async () => {
  render(<MarkdownRenderer text={TEXT} findMark={DESK_MARK} />);
  await vi.waitFor(() => {
    expect(Array.from(container.querySelectorAll("mark"), (mark) => mark.textContent)).toEqual([
      "desk",
    ]);
  });
  expect(container.querySelector("code")?.textContent).toBe("desk --sync");
  expect(container.textContent).toContain("Close the libredesk ticket");
  expect(container.textContent).toContain("== notes ==");
});

it.each([
  { source: "It is **a libredesk in bold** here.", marks: ["desk"] },
  { source: "It is **desk** and **libredesks**.", marks: ["desk", "desk"] },
  { source: "It is **a desk by a desk**, a desk.", marks: ["desk", "desk", "desk"] },
  { source: "It is ***desk*** here.", marks: ["desk"] },
  { source: "It is __one desk__ here.", marks: ["one desk"] },
  { source: "See [the libredesk page](https://a.example/x) now.", marks: ["desk"] },
  { source: "See [desk](src/a.ts) now.", marks: ["desk"] },
  {
    source: "It is **see [the desk](https://a.example/x) now** here.",
    marks: ["see the desk now"],
  },
  { source: "See [the **desk** page](https://a.example/x) now.", marks: ["the desk page"] },
])("puts the mark around bold words and links, so its color wins: $source", async (row) => {
  render(<MarkdownRenderer text={row.source} findMark={null} />);
  await vi.waitFor(() => expect(container.textContent).toContain("desk"));
  const plain = container.textContent;
  render(<MarkdownRenderer text={row.source} findMark={DESK_MARK} />);
  await vi.waitFor(() => expect(container.querySelector("mark")).not.toBeNull());
  const marks = Array.from(container.querySelectorAll("mark"));
  expect(marks.map((mark) => mark.textContent)).toEqual(row.marks);
  expect(marks.filter((mark) => mark.closest("strong, a"))).toEqual([]);
  expect(container.textContent).toBe(plain);
});

it("draws no mark once the mark is gone", async () => {
  render(<MarkdownRenderer text={TEXT} findMark={null} />);
  await vi.waitFor(() => {
    expect(container.textContent).toContain("Close the libredesk ticket");
  });
  expect(container.querySelector("mark")).toBeNull();
});
