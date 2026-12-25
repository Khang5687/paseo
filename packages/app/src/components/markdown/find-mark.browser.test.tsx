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

it("draws no mark once the mark is gone", async () => {
  render(<MarkdownRenderer text={TEXT} findMark={null} />);
  await vi.waitFor(() => {
    expect(container.textContent).toContain("Close the libredesk ticket");
  });
  expect(container.querySelector("mark")).toBeNull();
});
