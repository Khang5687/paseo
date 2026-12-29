import { assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import { act, useMemo, useRef, useState, type RefCallback } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { useOverlayRegistration } from "@/keyboard";
import { mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { focusWaitingBox, isInWaitingBox, useWaitingBox } from "./index";
import { WaitingPermissionBox } from "./permission-box";

afterEach(unmountFromApp);

const ADDRESS = { serverId: "host", agentId: "agent", kind: "permission" } as const;

function Box() {
  const ref = useRef<HTMLDivElement>(null);
  const box = useMemo(
    () => ({
      ...ADDRESS,
      focus: () => ref.current?.focus(),
      hasFocus: () => document.activeElement === ref.current,
    }),
    [],
  );
  useWaitingBox(box);
  return <div ref={ref} tabIndex={-1} id="box" />;
}

function Chat({ shown }: { shown: boolean }) {
  return (
    <>
      <textarea id="message" />
      {shown ? <Box /> : null}
    </>
  );
}

const doNothing = () => undefined;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 80)));

/** What he can do between the press and the moment the box shows. */
const DOES = {
  nothing: async () => {},
  "hold the shortcut": async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", altKey: true, repeat: true }));
  },
  "type a letter": async () => userEvent.keyboard("a"),
  "press Escape": async () => userEvent.keyboard("{Escape}"),
  "paste or dictate": async () => {
    document.activeElement?.dispatchEvent(
      new InputEvent("beforeinput", { bubbles: true, inputType: "insertFromPaste" }),
    );
  },
  click: async () => userEvent.click(document.getElementById("message") as HTMLElement),
} as const;
const LETS_THE_BOX_COME = new Set<keyof typeof DOES>(["nothing", "hold the shortcut"]);

describe("the keyboard on its way to a box that is not there yet", () => {
  it("rule: goes to the box, unless he typed, pasted or clicked in the meantime", async () => {
    await assertProperty(
      asyncProperty(constantFrom(...(Object.keys(DOES) as (keyof typeof DOES)[])), async (does) => {
        await mountInApp(<Chat shown={false} />);
        document.getElementById("message")?.focus();
        focusWaitingBox(ADDRESS, doNothing);
        expect(isInWaitingBox(ADDRESS)).toBe(true);
        await DOES[does]();
        await mountInApp(<Chat shown />);
        await settle();
        const isInBox = document.activeElement?.id === "box";
        expect(isInBox).toBe(LETS_THE_BOX_COME.has(does));
        expect(isInWaitingBox(ADDRESS)).toBe(isInBox);
        await unmountFromApp();
      }),
      { numRuns: 20 },
    );
  });
});

function Palette() {
  const { ref } = useOverlayRegistration({
    keys: ["Enter"],
    active: true,
    layer: 20,
    onKeyDown: () => false,
  });
  return (
    <div ref={ref as RefCallback<HTMLDivElement>} tabIndex={-1}>
      <input id="search" />
    </div>
  );
}

let showPalette = (_open: boolean) => {};

function ChatUnderPalette() {
  const [open, setOpen] = useState(false);
  showPalette = setOpen;
  return (
    <>
      <button type="button" id="opener" />
      <Chat shown />
      {open ? <Palette /> : null}
    </>
  );
}

describe("a Command Center that takes the keyboard back while it closes", () => {
  async function pressEnterInPalette() {
    await mountInApp(<ChatUnderPalette />);
    document.getElementById("opener")?.focus();
    act(() => showPalette(true));
    document.getElementById("search")?.focus();
    focusWaitingBox(ADDRESS, doNothing);
    expect(document.activeElement?.id).toBe("box");
    await Promise.resolve();
    expect(document.activeElement?.id).toBe("search");
  }

  it("leaves the keyboard in the box once it is gone, and is then done with it", async () => {
    await pressEnterInPalette();
    act(() => showPalette(false));
    await settle();
    expect(document.activeElement?.id).toBe("box");
    document.getElementById("message")?.focus();
    await settle();
    expect(document.activeElement?.id).toBe("message");
  });

  it("leaves the keyboard where he clicked in the meantime", async () => {
    await pressEnterInPalette();
    act(() => showPalette(false));
    await userEvent.click(document.getElementById("message") as HTMLElement);
    await settle();
    expect(document.activeElement?.id).toBe("message");
  });
});

let answerFirst = () => {};

function TwoBoxes() {
  const [ids, setIds] = useState(["first", "second"]);
  answerFirst = () => setIds(["second"]);
  return ids.map((id, index) => (
    <WaitingPermissionBox key={id} serverId="host" agentId="agent" isNext={index === 0}>
      <input id={id} />
    </WaitingPermissionBox>
  ));
}

it("the second box of a chat keeps its words and the cursor when the first is answered", async () => {
  await mountInApp(<TwoBoxes />);
  await userEvent.click(document.getElementById("second") as HTMLElement);
  await userEvent.keyboard("half an answer");
  act(() => answerFirst());
  expect(document.getElementById("first")).toBeNull();
  const second = document.getElementById("second") as HTMLInputElement;
  expect(second.value).toBe("half an answer");
  expect(document.activeElement).toBe(second);
});
