import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { array, assert as assertProperty, constantFrom, integer, property } from "fast-check";
import React, { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n as testI18n } from "@/i18n/i18next";
import { AnswersFooter } from "./answers-footer";

// Load translations so Copy answers carries its real name.
void testI18n;

const nothing = () => null;
const NOWHERE: { serverId: string; agentId: string }[] = [];

// The words of a hold come from the Send setting.
const queries = new QueryClient();
const Footer = (props: ComponentProps<typeof AnswersFooter>) => (
  <QueryClientProvider client={queries}>
    <AnswersFooter {...props} />
  </QueryClientProvider>
);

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

const SEND_WORDS = ["Send", "all", "21", "of", "the", "answers", "now"];

it("rule: Send stays whole on the screen however long its words and narrow the page", async () => {
  await page.viewport(800, 800);
  assertProperty(
    property(
      array(constantFrom(...SEND_WORDS), { minLength: 1, maxLength: 5 }),
      integer({ min: 260, max: 640 }),
      (words, width) => {
        container.style.width = `${width}px`;
        act(() =>
          root.render(
            <Footer
              summary="1 of 24 answered · skipped ones stay open"
              sendLabel={words.join(" ")}
              getCopyText={nothing}
              answered={1}
              sending={false}
              sendsTo={NOWHERE}
              onSend={nothing}
              ids="footer"
            />,
          ),
        );
        const bar = container.getBoundingClientRect();
        for (const part of ["send", "copy"]) {
          expect(box(part).right).toBeLessThanOrEqual(bar.right + 1);
          expect(box(part).left).toBeGreaterThanOrEqual(bar.left - 1);
        }
      },
    ),
    { numRuns: 25 },
  );
});

describe("the bar with Send", () => {
  // The longer word stands in for a phone's big text, which a browser does not have.
  it.each(["Send 1 answer", "Send all 24 of the answers"])(
    "keeps the words readable and the whole Send on the screen: %s",
    async (sendLabel) => {
      await page.viewport(800, 800);
      act(() =>
        root.render(
          <Footer
            summary="1 of 24 answered · skipped ones stay open"
            sendLabel={sendLabel}
            getCopyText={nothing}
            answered={1}
            sending={false}
            sendsTo={NOWHERE}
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

it("sends once for a tap, and the other way once for a hold", async () => {
  await page.viewport(400, 800);
  const onSend = vi.fn();
  act(() =>
    root.render(
      <Footer
        summary="1 of 1 answered"
        sendLabel="Send 1 answer"
        sendsTo={NOWHERE}
        getCopyText={nothing}
        answered={1}
        sending={false}
        onSend={onSend}
        ids="footer"
      />,
    ),
  );
  const send = page.getByTestId("footer-send");
  await send.click();
  expect(onSend.mock.calls).toEqual([["tap"]]);

  onSend.mockClear();
  await send.click({ delay: 900 });
  expect(onSend.mock.calls).toEqual([["hold"]]);
});
