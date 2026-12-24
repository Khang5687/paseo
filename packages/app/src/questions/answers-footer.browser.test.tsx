import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n as testI18n } from "@/i18n/i18next";
import { AnswersFooter } from "./answers-footer";

// Load translations so Copy answers carries its real name.
void testI18n;

const nothing = () => null;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const box = (part: string) =>
  container.querySelector(`[data-testid="footer-${part}"]`)!.getBoundingClientRect();

describe("the bar with Send", () => {
  // The longer word stands in for a phone's big text, which a browser does not have.
  it.each(["Send 1 answer", "Send all 24 of the answers"])(
    "keeps the words readable and the whole Send on the screen: %s",
    async (sendLabel) => {
      await page.viewport(800, 800);
      act(() =>
        root.render(
          <AnswersFooter
            summary="1 of 24 answered · skipped ones stay open"
            sendLabel={sendLabel}
            getCopyText={nothing}
            answered={1}
            sending={false}
            onSend={nothing}
            ids="footer"
          />,
        ),
      );
      for (let width = 220; width <= 640; width += 20) {
        container.style.width = `${width}px`;
        const right = container.getBoundingClientRect().right;
        expect(box("summary").width, `words at ${width}`).toBeGreaterThanOrEqual(120);
        expect(box("send").right, `Send at ${width}`).toBeCloseTo(right, 0);
        expect(box("copy").left, `Copy at ${width}`).toBeGreaterThanOrEqual(0);
      }
      // Side by side again when there is room.
      expect(box("summary").top).toBeLessThan(box("send").bottom);
      expect(box("summary").bottom).toBeGreaterThan(box("send").top);
    },
  );
});
