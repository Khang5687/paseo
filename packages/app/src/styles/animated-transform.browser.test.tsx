import React from "react";
import { createRoot } from "react-dom/client";
import Animated, { makeMutable, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { expect, it, vi } from "vitest";

vi.stubGlobal("React", React);

function MovingView({ testID, offset }: { testID: string; offset: SharedValue<number> }) {
  // The tests run without the Babel plugin that finds the values a style reads, so name it.
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }), [offset]);
  return <Animated.View testID={testID} style={style} />;
}

// On phones, a view Reanimated wrote to once stays in its registry, and every React commit clones
// the way down to it again. The sidebar has one such view per row.
it("does not write a transform that did not change", async () => {
  const offset = makeMutable(0);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  root.render(
    <>
      <MovingView testID="still" offset={makeMutable(0)} />
      <MovingView testID="moved" offset={offset} />
    </>,
  );
  const view = (testID: string) => container.querySelector<HTMLElement>(`[data-testid=${testID}]`)!;
  await vi.waitFor(() => expect(view("moved")).not.toBeNull());

  offset.value = 12;
  await vi.waitFor(() => expect(view("moved").style.transform).toBe("translateY(12px)"));
  // Reanimated keeps what it wrote to an element here.
  expect(view("moved")).toHaveProperty("previousStyle");
  expect(view("still")).not.toHaveProperty("previousStyle");
  root.unmount();
});
