/**
 * @vitest-environment jsdom
 */
import { act, render } from "@testing-library/react";
import React from "react";
import { expect, it, vi } from "vitest";
import { useRevealedText } from "./use-revealed-text";

// Hermes, the engine of the phone apps, has no segmenter. The module looks for it when it loads.
vi.hoisted(() => {
  Object.defineProperty(Intl, "Segmenter", { configurable: true, value: undefined });
});

it("renders once for each arrival where the engine cannot pace the text", async () => {
  const shown: string[] = [];
  function Reply({ text, phase }: { text: string; phase: "streaming" | "complete" }) {
    shown.push(useRevealedText(text, phase));
    return null;
  }
  const view = render(<Reply text="Hello" phase="streaming" />);
  for (const text of ["Hello there", "Hello there, more"]) {
    await act(async () => view.rerender(<Reply text={text} phase="streaming" />));
  }
  await act(async () => view.rerender(<Reply text="Hello there, more." phase="complete" />));

  expect(shown).toEqual(["Hello", "Hello there", "Hello there, more", "Hello there, more."]);
});
