import { act, cleanup, render, renderHook } from "@testing-library/react";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import * as Clipboard from "expo-clipboard";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n as testI18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { OutputActions } from "./output-actions";
import { useHeldOutput } from "./use-held-output.native";

void testI18n;

// A touch screen: no mouse to select with.
vi.mock("@/hooks/hover-reveal", () => ({ useRevealsWithoutHover: () => true }));

const PHONE = {
  frame: { x: 0, y: 0, width: 360, height: 792 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};
const SIGN_IN = [
  "! First copy your one-time code: 3F8A-91BC",
  "",
  "Open https://github.com/login/device",
  "  Waiting for you",
].join("\n");

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

async function show(output: string, width = 360) {
  await page.viewport(width, 792);
  const view = (text: string) => (
    <SafeAreaProvider initialMetrics={PHONE}>
      <ViewportProvider>
        <CoreRegistriesProvider>
          <KeyboardRoot>
            <PortalProvider>
              <BottomSheetModalProvider>
                <OutputActions output={text} />
                <PortalHost name="modal" />
              </BottomSheetModalProvider>
            </PortalProvider>
          </KeyboardRoot>
        </CoreRegistriesProvider>
      </ViewportProvider>
    </SafeAreaProvider>
  );
  const shown = render(view(output));
  return { ...shown, print: (text: string) => shown.rerender(view(text)) };
}

it("copies only the code or only the address, and says so without moving its neighbour", async () => {
  const { getByTestId } = await show(SIGN_IN);
  const code = getByTestId("code-run-copy-code");
  const link = getByTestId("code-run-copy-link");
  expect(code.textContent).toBe("Copy 3F8A-91BC");
  expect(link.textContent).toBe("Copy link");
  const linkLeft = link.getBoundingClientRect().left;

  await userEvent.click(code);
  await expect.poll(() => code.textContent).toBe("Copied");
  expect(await Clipboard.getStringAsync()).toBe("3F8A-91BC");
  // Layout is measured in whole pixels.
  expect(Math.abs(link.getBoundingClientRect().left - linkLeft)).toBeLessThan(1);

  await userEvent.click(link);
  expect(await Clipboard.getStringAsync()).toBe("https://github.com/login/device");
});

it("names each address when there are several, and keeps a long one inside the row", async () => {
  const long = `https://example.com/${"a".repeat(300)}`;
  const { getByTestId, getAllByTestId } = await show(`${long}\nhttps://x.dev/new`);
  const row = getByTestId("code-run-output-actions").getBoundingClientRect();
  const links = getAllByTestId("code-run-copy-link");
  expect(links[0].textContent).toBe("Copy x.dev/new");
  for (const link of links)
    expect(link.getBoundingClientRect().right).toBeLessThanOrEqual(row.right);
});

it("offers no chip for plain output", async () => {
  const { queryByTestId } = await show("added 12 packages in 3s");
  expect(queryByTestId("code-run-copy-code")).toBeNull();
  expect(queryByTestId("code-run-copy-link")).toBeNull();
  expect(queryByTestId("code-run-select")).not.toBeNull();
});

it("opens the output to pick a line, and new output does not change what is open", async () => {
  const { getByTestId, findAllByTestId, getAllByTestId, print } = await show(SIGN_IN, 1024); // A tablet: the phone sheet is e2e's.
  await userEvent.click(getByTestId("code-run-select"));
  const lines = await findAllByTestId("code-run-select-line");
  expect(lines.map((line) => line.textContent)).toEqual([
    "! First copy your one-time code: 3F8A-91BC",
    "Open https://github.com/login/device",
    "  Waiting for you",
  ]);
  const copyLine = getByTestId("code-run-select-copy-line");
  expect(copyLine.getAttribute("aria-disabled")).toBe("true");

  await userEvent.click(lines[2]);
  print(`${SIGN_IN}\nmore output`);
  expect(getAllByTestId("code-run-select-line")).toHaveLength(3);
  expect(getAllByTestId("code-run-select-line")[2].getAttribute("aria-selected")).toBe("true");
  await userEvent.click(copyLine);
  await expect.poll(() => Clipboard.getStringAsync()).toBe("Waiting for you");

  await userEvent.click(getByTestId("code-run-select-copy-all"));
  await expect.poll(() => Clipboard.getStringAsync()).toBe(SIGN_IN);
});

// A phone's own rules; a browser has no native text to select, so this drives the touches.
it("holds the output on a phone from the touch that selects until a tap", async () => {
  vi.useFakeTimers();
  try {
    const { result, rerender } = renderHook(({ output }) => useHeldOutput(output), {
      initialProps: { output: "one" },
    });
    const at = (pageY: number) => ({ nativeEvent: { pageX: 10, pageY } }) as never;
    const { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel } = result.current.boxProps;
    const print = (output: string) => rerender({ output });
    const rest = () => act(() => vi.advanceTimersByTime(350));

    // A scroll holds nothing, whether the finger moves or the scroll view takes the touch.
    act(() => onTouchStart?.(at(10)));
    act(() => onTouchMove?.(at(60)));
    rest();
    act(() => onTouchEnd?.(at(60)));
    print("one");
    act(() => onTouchStart?.(at(10)));
    act(() => onTouchCancel?.(at(10)));
    print("one two");
    expect(result.current).toMatchObject({ shown: "one two", behind: false });

    // A line that comes right after the finger lands waits too: it would break the long press.
    act(() => onTouchStart?.(at(10)));
    print("one two three");
    expect(result.current).toMatchObject({ shown: "one two", behind: false });
    rest();
    expect(result.current).toMatchObject({ shown: "one two", behind: true });
    act(() => onTouchEnd?.(at(10)));
    print("one two three four");
    expect(result.current).toMatchObject({ shown: "one two", behind: true });

    // He scrolls the paused output: his selection stays.
    act(() => onTouchStart?.(at(10)));
    act(() => onTouchCancel?.(at(10)));
    expect(result.current).toMatchObject({ shown: "one two", behind: true });

    act(() => onTouchStart?.(at(10)));
    act(() => onTouchEnd?.(at(10)));
    expect(result.current).toMatchObject({ shown: "one two three four", behind: false });
  } finally {
    vi.useRealTimers();
  }
});
