import React, { act, useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { View } from "react-native";
import { type IndicatorLoop, useIndicatorLoop } from "@/components/indicator-motion/loop.web";
import { setAppBehind } from "@/desktop/app-behind/state";
import { StreamedText } from "@/plugins/react-native/streamed-text";
import { useRevealedText } from "./use-revealed-text";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SLIDING: IndicatorLoop = {
  keyframes: [
    { transform: "translateY(0px)", easing: "steps(27)" },
    { transform: "translateY(-378px)" },
  ],
  durationMs: 900,
  phase: "shared",
};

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
  setAppBehind(false);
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

  it("spreads text that arrives after a pause over several steps", async () => {
    let text = "Hello ";
    act(() => renderStreamedText(text, "streaming"));
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    text += "world ".repeat(5);
    flushSync(() => renderStreamedText(text, "streaming"));
    await expect.poll(() => host.textContent).toBe(text);
    await new Promise((resolve) => setTimeout(resolve, 300));

    const lengths: number[] = [];
    const changes = new MutationObserver(() => lengths.push(host.textContent.length));
    changes.observe(host, { childList: true, characterData: true, subtree: true });
    const before = text.length;
    text += "again ".repeat(40);
    flushSync(() => renderStreamedText(text, "streaming"));
    await expect.poll(() => host.textContent).toBe(text);
    changes.disconnect();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

    expect(lengths[0] - before).toBeLessThan((text.length - before) / 2);
    expect(lengths.length).toBeGreaterThan(5);
  });

  it("moves the loops with the words, and lets them go after the last", async () => {
    function LoopBesideText({ text }: { text: string }) {
      const loopRef = useIndicatorLoop(SLIDING);
      return (
        <>
          <View ref={loopRef} testID="loop" />
          <StreamedText text={text} phase="streaming" />
        </>
      );
    }
    act(() => root.render(<LoopBesideText text="Hello " />));
    const [loop] = host.querySelector('[data-testid="loop"]')!.getAnimations();
    expect(loop.playState).toBe("running");

    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    const text = `Hello ${"world ".repeat(40)}`;
    const atTheWords = new Set<string>();
    const changes = new MutationObserver(() => atTheWords.add(loop.playState));
    changes.observe(host, { childList: true, characterData: true, subtree: true });
    flushSync(() => root.render(<LoopBesideText text={text} />));
    await expect.poll(() => host.textContent).toBe(text);
    changes.disconnect();
    expect([...atTheWords]).toEqual(["paused"]);

    await expect.poll(() => loop.playState, { timeout: 3_000 }).toBe("running");
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  });

  it("renders only when words appear while text arrives without a render", async () => {
    let now = "Hello ";
    let renders = 0;
    const listeners = new Set<() => void>();
    const liveText = {
      read: () => now,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const arrive = (chunk: string) => {
      now += chunk;
      for (const listener of listeners) listener();
    };
    function Reply({ text, phase }: { text: string; phase: "streaming" | "complete" }) {
      renders += 1;
      return <>{useRevealedText(text, phase, liveText)}</>;
    }
    act(() => root.render(<Reply text={now} phase="streaming" />));
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    let changes = 0;
    const observer = new MutationObserver(() => {
      changes += 1;
    });
    observer.observe(host, { childList: true, characterData: true, subtree: true });
    renders = 0;
    for (let index = 0; index < 12; index += 1) {
      arrive("again and again ");
      await new Promise((resolve) => setTimeout(resolve, 7));
    }
    await expect.poll(() => host.textContent).toBe(now);
    observer.disconnect();
    expect(renders).toBe(changes);

    // A render for another reason brings the text the row was first rendered with.
    flushSync(() => root.render(<Reply text="Hello " phase="streaming" />));
    expect(host.textContent).toBe(now);

    // Text that comes after the render of a new row, before the row listens, still shows.
    function ArrivesInBetween() {
      useLayoutEffect(() => arrive("and then"), []);
      return null;
    }
    flushSync(() =>
      root.render(
        <>
          <Reply key="new" text={now} phase="streaming" />
          <ArrivesInBetween />
        </>,
      ),
    );
    await expect.poll(() => host.textContent).toBe(now);
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  });

  it("behind another app shows all words five times a second, and the rest at once in front", async () => {
    let text = "Hello ";
    act(() => renderStreamedText(text, "streaming"));
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    setAppBehind(true);
    const arrive = () => {
      text += "again and again ";
      flushSync(() => renderStreamedText(text, "streaming"));
    };
    let shownAt = performance.now();
    let longestWait = 0;
    const shown: boolean[] = [];
    const changes = new MutationObserver(() => {
      longestWait = Math.max(longestWait, performance.now() - shownAt);
      shownAt = performance.now();
      shown.push(host.textContent === text);
    });
    changes.observe(host, { childList: true, characterData: true, subtree: true });
    const startedAt = performance.now();
    while (performance.now() - startedAt < 1_100) {
      arrive();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    changes.disconnect();
    // Every step shows all there is, and no more than five or six steps fit.
    expect(shown.length).toBeGreaterThanOrEqual(4);
    expect(shown.length).toBeLessThanOrEqual(6);
    expect(shown).not.toContain(false);
    expect(longestWait).toBeLessThan(260);

    arrive();
    expect(host.textContent).not.toBe(text);
    flushSync(() => setAppBehind(false));
    expect(host.textContent).toBe(text);
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  });
});
