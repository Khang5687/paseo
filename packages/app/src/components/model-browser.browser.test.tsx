import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  nat,
} from "fast-check";
import React, { act, useCallback, useLayoutEffect, useMemo, type CSSProperties } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
// eslint-disable-next-line no-restricted-imports -- The search box of the test, with nothing on it.
import { TextInput, View, type TextInputKeyPressEvent } from "react-native";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { ModelBrowser, ModelBrowserRow, useModelBrowser } from "@/components/model-browser";
import { createRegistriesRoot } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import type { KeyboardInputEvent } from "@/keyboard";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import { ViewportProvider } from "@/shell-layout/viewport-provider";

const ROW_WIDTH = 240;
const ROW_FRAME_STYLE = { width: ROW_WIDTH } as const;
const LEADING_STYLE = { width: 14, height: 14 } as const;
const TRAILING_STYLE = { width: 20, height: 20 } as const;
const LEADING_SLOT = <View style={LEADING_STYLE} />;
const TRAILING_SLOT = <View testID="row-trailing-action" style={TRAILING_STYLE} />;
const NOOP = () => {};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function mount(node: React.ReactNode) {
  container = document.createElement("div");
  container.style.cssText = `width:${ROW_WIDTH}px;display:flex;flex-direction:column;overflow:hidden;`;
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <ViewportProvider>
        <View style={ROW_FRAME_STYLE}>{node}</View>
      </ViewportProvider>,
    );
  });
}

/** One provider's models with the search box over them, as the picker shows them. */
function Picker({
  count,
  height,
  onSelect,
}: {
  count: number;
  height: number;
  onSelect: (provider: string, modelId: string) => void;
}) {
  const providers = useMemo<ProviderSelectorProvider[]>(
    () => [
      {
        id: "p",
        label: "Provider",
        modelSelection: {
          kind: "models",
          rows: Array.from({ length: count }, (_, index) => ({
            favoriteKey: `p:m${index}`,
            provider: "p",
            providerLabel: "Provider",
            modelId: `m${index}`,
            modelLabel: `Model ${index}`,
          })),
        },
      },
    ],
    [count],
  );
  const state = useModelBrowser({
    providers,
    selectedProvider: "p",
    selectedModel: "m0",
    isLoading: false,
  });
  const { drillDown } = state;
  useLayoutEffect(() => drillDown("p", "Provider"), [drillDown]);
  const style = useMemo<CSSProperties>(
    () => ({ height, width: 320, display: "flex", flexDirection: "column" }),
    [height],
  );
  return (
    <div style={style}>
      <SearchBox onKeyDown={state.keyboard.onKeyDown} />
      <ModelBrowser state={state} onSelect={onSelect} />
    </div>
  );
}

function SearchBox({ onKeyDown }: { onKeyDown: (event: KeyboardInputEvent) => boolean }) {
  const handleKeyPress = useCallback(
    (event: TextInputKeyPressEvent) => {
      if (onKeyDown(event.nativeEvent as unknown as KeyboardInputEvent)) event.preventDefault();
    },
    [onKeyDown],
  );
  return <TextInput testID="search" onKeyPress={handleKeyPress} />;
}

const PICKED = vi.fn<(provider: string, modelId: string) => void>();

/** A new picker, drawn once: the list has not told yet which rows it shows. */
function openPicker(count: number, height: number) {
  act(() => root?.unmount());
  container?.remove();
  PICKED.mockClear();
  container = document.createElement("div");
  container.style.cssText = "position:fixed;left:0;top:0;";
  document.body.appendChild(container);
  root = createRegistriesRoot(container);
  const queryClient = new QueryClient();
  act(() =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ViewportProvider>
            <Picker count={count} height={height} onSelect={PICKED} />
          </ViewportProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

const view = (testID: string) => document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

/** The rows that are whole in the list now, by their number. */
function shownRows(): number[] {
  const list = view("compact-model-list")!.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLElement>('[data-testid^="model-row-p-m"]')]
    .filter((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return top >= list.top - 1 && bottom <= list.bottom + 1;
    })
    .map((row) => Number(row.dataset.testid!.slice("model-row-p-m".length)));
}

/** The mouse button goes down and up in the same place, like a hand's. */
async function click(row: number) {
  const { left, top, width, height } = view(`model-row-p-m${row}`)!.getBoundingClientRect();
  const page = window.frameElement?.getBoundingClientRect();
  const scale = page ? page.width / window.innerWidth : 1;
  const at = {
    x: (page?.left ?? 0) + (left + width / 2) * scale,
    y: (page?.top ?? 0) + (top + height / 2) * scale,
    button: "left" as const,
    clickCount: 1,
  };
  const session = cdp();
  await act(() => session.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at }));
  await frame();
  await act(() => session.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }));
  await frame();
}

test("rule: a click on a model takes that model, also right after the list came up", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 1, max: 80 }),
      integer({ min: 160, max: 480 }),
      nat(),
      async (count, height, pick) => {
        openPicker(count, height);
        const rows = shownRows();
        const row = rows[pick % rows.length];
        await click(row);
        expect(PICKED.mock.calls).toEqual([["p", `m${row}`]]);
      },
    ),
    { numRuns: 20 },
  );
}, 30_000);

/** Up from the first model goes round to the last. Then more keys, and Enter. */
async function walkAndPick(count: number, height: number, more: ("ArrowUp" | "ArrowDown")[]) {
  openPicker(count, height);
  const search = view("search")!;
  act(() => search.focus());
  let row = 0;
  for (const key of ["ArrowUp", ...more]) {
    await act(() => userEvent.keyboard(`{${key}}`));
    row = (row + (key === "ArrowDown" ? 1 : -1) + count) % count;
  }
  for (let tries = 0; tries < 120 && !shownRows().includes(row); tries += 1) await frame();
  expect(shownRows()).toContain(row);
  expect(document.activeElement).toBe(search);
  await act(() => userEvent.keyboard("{Enter}"));
  expect(PICKED.mock.calls).toEqual([["p", `m${row}`]]);
}

const ARROW = constantFrom<"ArrowUp" | "ArrowDown">("ArrowUp", "ArrowDown");

test("rule: the arrow keys reach every model, show it, and Enter takes it", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 2, max: 150 }),
      integer({ min: 160, max: 480 }),
      array(ARROW, { maxLength: 4 }),
      walkAndPick,
    ),
    { numRuns: 12 },
  );
}, 60_000);

test("rule: on a slow computer the arrow keys show the model too", async () => {
  const session = cdp();
  await session.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  try {
    await assertProperty(
      asyncProperty(
        integer({ min: 30, max: 50 }),
        integer({ min: 300, max: 480 }),
        array(ARROW, { minLength: 1, maxLength: 2 }),
        walkAndPick,
      ),
      { numRuns: 4, endOnFailure: true },
    );
  } finally {
    await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }
}, 60_000);

describe("ModelBrowserRow truncation", () => {
  it("shrinks and ellipsizes a long label beside a description without overflowing", () => {
    mount(
      <ModelBrowserRow
        label="Opus 5.5 (Planner/Verifier with a very long profile name)"
        description="Claude · Extra high"
        selected
        selectionIndicator
        leadingSlot={LEADING_SLOT}
        trailingSlot={TRAILING_SLOT}
        onPress={NOOP}
        testID="long-profile-row"
      />,
    );

    const row = document.querySelector('[data-testid="long-profile-row"]');
    expect(row).toBeInstanceOf(HTMLElement);
    const rowRect = (row as HTMLElement).getBoundingClientRect();

    const trailing = document.querySelector('[data-testid="row-trailing-action"]');
    expect(trailing).toBeInstanceOf(HTMLElement);
    const trailingRect = (trailing as HTMLElement).getBoundingClientRect();

    // Trailing action stays inside the constrained row width.
    expect(trailingRect.right).toBeLessThanOrEqual(rowRect.right + 1);

    const labelEl = Array.from((row as HTMLElement).querySelectorAll<HTMLElement>("*")).find(
      (el) => el.children.length === 0 && el.textContent?.startsWith("Opus 5.5"),
    );
    expect(labelEl).toBeTruthy();
    const labelRect = labelEl!.getBoundingClientRect();

    // Label shrinks cleanly inside the 240px row and ellipsizes rather than overflowing.
    expect(rowRect.width).toBeLessThanOrEqual(ROW_WIDTH + 1);
    expect(labelRect.right).toBeLessThanOrEqual(trailingRect.left + 1);
    expect(labelEl!.scrollWidth).toBeGreaterThan(labelEl!.clientWidth);
  });

  it("ellipsizes a long label without a description inside a constrained row", () => {
    mount(
      <ModelBrowserRow
        label="Gemini 4 Neon (Planner/Verifier ultra long profile label)"
        selected
        selectionIndicator
        leadingSlot={LEADING_SLOT}
        onPress={NOOP}
        testID="long-label-only-row"
      />,
    );

    const row = document.querySelector('[data-testid="long-label-only-row"]') as HTMLElement;
    const rowRect = row.getBoundingClientRect();
    const labelEl = Array.from(row.querySelectorAll<HTMLElement>("*")).find(
      (el) => el.children.length === 0 && el.textContent?.startsWith("Gemini 4 Neon"),
    );
    expect(labelEl).toBeTruthy();
    expect(rowRect.width).toBeLessThanOrEqual(ROW_WIDTH + 1);
    expect(labelEl!.getBoundingClientRect().right).toBeLessThanOrEqual(rowRect.right + 1);
    expect(labelEl!.scrollWidth).toBeGreaterThan(labelEl!.clientWidth);
  });

  it("truncates a long description before shrinking a short label", () => {
    mount(
      <ModelBrowserRow
        label="Bursty"
        description="Emits tokens in uneven bursts separated by idle gaps, representing long descriptions"
        leadingSlot={LEADING_SLOT}
        onPress={NOOP}
        testID="short-label-long-desc-row"
      />,
    );

    const row = document.querySelector('[data-testid="short-label-long-desc-row"]') as HTMLElement;
    const labelEl = Array.from(row.querySelectorAll<HTMLElement>("*")).find(
      (el) => el.children.length === 0 && el.textContent === "Bursty",
    );
    const descEl = Array.from(row.querySelectorAll<HTMLElement>("*")).find(
      (el) => el.children.length === 0 && el.textContent?.startsWith("Emits tokens"),
    );
    expect(labelEl).toBeTruthy();
    expect(descEl).toBeTruthy();
    // Short label keeps its exact width (zero truncation) while description fills and ellipsizes.
    expect(labelEl!.scrollWidth).toBe(labelEl!.clientWidth);
    expect(descEl!.scrollWidth).toBeGreaterThan(descEl!.clientWidth);
  });
});
