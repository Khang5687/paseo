/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useTextTap } from "./use-text-tap";

vi.mock("@/constants/platform", () => ({ isNative: true, isWeb: false }));

const at = (timestamp: number) => ({ nativeEvent: { timestamp } }) as never;

it("answers a tap, and not the hold that selects text", () => {
  const onTap = vi.fn();
  const { result } = renderHook(() => useTextTap(onTap));
  const press = (ms: number) =>
    act(() => {
      result.current.onPressIn?.(at(1000));
      result.current.onPress(at(1000 + ms));
    });
  press(450);
  expect(onTap).not.toHaveBeenCalled();
  press(90);
  expect(onTap).toHaveBeenCalledTimes(1);
});
