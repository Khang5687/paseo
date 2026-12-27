import React, { act } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StreamedText } from "@/plugins/react-native/streamed-text";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function renderStreamedText(text: string, phase: "streaming" | "complete") {
  root.render(<StreamedText text={text} phase={phase} />);
}

function flushCompletedTextAndAssert(text: string) {
  flushSync(() => renderStreamedText(text, "complete"));
  expect(host.textContent).toBe(text);
}

describe("useRevealedText", () => {
  it("paints completed text in a single commit without a truncated streaming frame", () => {
    const full = `Hello ${"world ".repeat(80)}done.`;
    act(() => renderStreamedText("Hello ", "streaming"));
    act(() => renderStreamedText(full, "streaming"));

    // Flush the synchronous commit before passive effects run: the DOM must already contain full text.
    act(() => flushCompletedTextAndAssert(full));
    expect(host.textContent).toBe(full);
  });

  it.each([
    { arrival: "at once", perFrame: 0 },
    { arrival: "in every frame, ahead of the reveal", perFrame: 40 },
  ])("changes the page thirty times a second while text arrives $arrival", async ({ perFrame }) => {
    let text = "Hello ";
    act(() => renderStreamedText(text, "streaming"));
    let reveals = 0;
    const changes = new MutationObserver(() => {
      reveals += 1;
    });
    changes.observe(host, { childList: true, characterData: true, subtree: true });
    text += "world ".repeat(400);
    act(() => renderStreamedText(text, "streaming"));

    // Outside act, which would hold every update back to its end.
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    const startedAt = performance.now();
    while (performance.now() - startedAt < 500) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (perFrame === 0) continue;
      text += "x".repeat(perFrame);
      flushSync(() => renderStreamedText(text, "streaming"));
    }
    const steps = ((performance.now() - startedAt) * 30) / 1000;
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    changes.disconnect();

    expect(host.textContent.length).toBeGreaterThan(1_000);
    expect(reveals).toBeGreaterThan(steps / 2);
    expect(reveals).toBeLessThan(steps + 2);
  });
});
