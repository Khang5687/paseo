import { assert as assertProperty, asyncProperty, boolean, constantFrom } from "fast-check";
import type { RefCallback } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useOverlayRegistration } from "@/keyboard";
import { createRegistriesRoot } from "@/core-actions/testing";
import { requestTerminalAutofocus } from "@/components/terminal-autofocus";
import {
  isReturningFocus,
  lendFocus,
  registerMessageBoxFocus,
  returnFocusToMessageBox,
} from "./focus-return";

/** What has the keyboard when the box opens: the message box, or a menu row. */
type Opener = "message box" | "menu row that goes" | "menu row that stays" | "nothing";

/** `shown`: a dialog that is closing stays on the page until its animation ends. */
function Dialog({ open, shown }: { open: boolean; shown: boolean }) {
  const overlay = useOverlayRegistration({
    keys: ["Escape"],
    active: open,
    layer: 20,
    onKeyDown: () => false,
  });
  return shown ? (
    <div ref={overlay.ref as RefCallback<HTMLDivElement>} tabIndex={-1}>
      <input id="field" />
    </div>
  ) : null;
}

let container: HTMLElement;
let root: Root;
let unregister: () => void;

function draw(row: boolean, open: boolean, shown = open): void {
  flushSync(() => {
    root.render(
      <>
        <textarea id="message box" />
        {row ? <button type="button" id="row" /> : null}
        <Dialog open={open} shown={shown} />
      </>,
    );
  });
}

function focus(opener: Opener): void {
  (document.activeElement as HTMLElement | null)?.blur();
  if (opener === "message box") document.getElementById("message box")?.focus();
  else if (opener !== "nothing") document.getElementById("row")?.focus();
}

async function settle(): Promise<void> {
  for (let frame = 0; frame < 4; frame += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

const openers = constantFrom<Opener>(
  "message box",
  "menu row that goes",
  "menu row that stays",
  "nothing",
);
const PLACE_AFTER: Record<Opener, string> = {
  "message box": "message box",
  "menu row that goes": "message box",
  "menu row that stays": "row",
  nothing: "message box",
};

describe("where the keyboard goes after a box closes", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRegistriesRoot(container);
    unregister = registerMessageBoxFocus(() => document.getElementById("message box")?.focus());
  });

  afterEach(() => {
    unregister();
    root.unmount();
    container.remove();
  });

  it("rule: back where it was, or to the message box when that place is gone", async () => {
    await assertProperty(
      asyncProperty(openers, boolean(), async (opener, fadesOut) => {
        draw(true, false);
        focus(opener);
        const isRowKept = opener !== "menu row that goes";
        draw(isRowKept, true);
        await settle();
        expect(document.activeElement?.id).toBe("field");
        draw(isRowKept, false, fadesOut);
        await settle();
        draw(isRowKept, false);
        await settle();
        expect(document.activeElement?.id).toBe(PLACE_AFTER[opener]);
      }),
      { numRuns: 24 },
    );
  });

  it("rule: a question gives it back too, but after a yes only to a place that is still there", async () => {
    await assertProperty(
      asyncProperty(openers, boolean(), async (opener, answeredYes) => {
        draw(true, false);
        focus(opener);
        const giveBack = lendFocus();
        expect(document.activeElement).toBe(document.body);
        draw(opener !== "menu row that goes", false);
        giveBack(answeredYes);
        await settle();
        const isGone = opener === "menu row that goes" || opener === "nothing";
        expect(document.activeElement?.id).toBe(isGone && answeredYes ? "" : PLACE_AFTER[opener]);
      }),
      { numRuns: 24 },
    );
  });

  it("a terminal that opens takes the keyboard from it, but not once he typed", async () => {
    draw(true, false);
    const terminal = document.createElement("div");
    terminal.tabIndex = -1;
    container.append(terminal);
    for (const typed of [false, true]) {
      focus("nothing");
      returnFocusToMessageBox();
      await settle();
      expect(document.activeElement?.id).toBe("message box");
      if (typed) window.dispatchEvent(new KeyboardEvent("keydown", { key: "l" }));
      const stop = requestTerminalAutofocus(() => terminal.focus());
      expect(document.activeElement === terminal).toBe(!typed);
      stop?.();
    }
  });

  it("a terminal that waits for the box to close gets the keyboard", async () => {
    draw(true, false);
    const terminal = document.createElement("div");
    terminal.tabIndex = -1;
    container.append(terminal);
    focus("nothing");
    draw(true, true);
    await settle();
    requestTerminalAutofocus(() => terminal.focus());
    draw(true, false);
    await settle();
    await settle();
    expect(document.activeElement).toBe(terminal);
  });

  it("tells the message box to try once, as the tries are counted here", async () => {
    draw(true, false);
    focus("nothing");
    const seen: boolean[] = [];
    const stop = registerMessageBoxFocus(() => {
      seen.push(isReturningFocus());
      if (seen.length === 2) document.getElementById("message box")?.focus();
    });
    returnFocusToMessageBox();
    await settle();
    await settle();
    expect(seen).toEqual([true, true]);
    expect(isReturningFocus()).toBe(false);
    stop();
  });

  it("a menu that closes goes to its trigger or nowhere", async () => {
    function Menu({ open }: { open: boolean }) {
      const overlay = useOverlayRegistration({
        keys: ["Escape"],
        active: open,
        layer: 20,
        onKeyDown: () => false,
        restoreFocusRef: { current: null },
      });
      return open ? (
        <div ref={overlay.ref as RefCallback<HTMLDivElement>} tabIndex={-1}>
          <button type="button">Rename</button>
        </div>
      ) : null;
    }
    const drawMenu = (row: boolean, open: boolean) =>
      flushSync(() =>
        root.render(
          <>
            <textarea id="message box" />
            {row ? <button type="button" id="row" /> : null}
            <Menu open={open} />
          </>,
        ),
      );
    drawMenu(true, false);
    document.getElementById("row")?.focus();
    drawMenu(true, true);
    await settle();
    drawMenu(false, false);
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the keyboard with whatever took it in the meantime", async () => {
    draw(true, false);
    focus("menu row that goes");
    draw(false, true);
    await settle();
    draw(false, false);
    const next = document.createElement("input");
    container.append(next);
    next.focus();
    await settle();
    expect(document.activeElement).toBe(next);
  });
});
