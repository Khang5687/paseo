import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { StillView } from "./still-view";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
});

/** A style that counts how often a View resolves it, which is every time the View is drawn. */
function countedStyle() {
  const style = {
    reads: 0,
    value: {
      get opacity() {
        style.reads += 1;
        return 0.5;
      },
    },
  };
  return style;
}

it("shows new content without drawing the View again", () => {
  const outer = countedStyle();
  const inner = countedStyle();
  const show = (text: string) =>
    flushSync(() =>
      root.render(
        <StillView style={outer.value}>
          <span>first</span>
          <StillView style={inner.value}>{text}</StillView>
        </StillView>,
      ),
    );

  show("one");
  const boxes = Array.from(container.querySelectorAll("div"));
  const reads = [outer.reads, inner.reads];
  expect(container.textContent).toBe("firstone");
  expect(Math.min(...reads)).toBeGreaterThan(0);

  show("one two");
  expect(container.textContent).toBe("firstone two");
  expect([outer.reads, inner.reads]).toEqual(reads);
  expect(Array.from(container.querySelectorAll("div"))).toEqual(boxes);
});

it("draws the View again when a prop of its own changes", () => {
  flushSync(() => root.render(<StillView testID="before">text</StillView>));
  flushSync(() => root.render(<StillView testID="after">text</StillView>));

  expect(container.querySelector('[data-testid="after"]')?.textContent).toBe("text");
});
