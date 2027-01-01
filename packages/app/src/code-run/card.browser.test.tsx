import { act, cleanup, render } from "@testing-library/react";
import {
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  record as recordOf,
} from "fast-check";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n as testI18n } from "@/i18n/i18next";
import { CodeRunCard } from "./card";
import { forgetCodeRun, rememberCodeRun, setCodeRunLive } from "./store";
import type { CodeRunTarget } from "./target";

void testI18n;

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: vi.fn(),
  useHostRuntimeClient: () => null,
  useHostRuntimeConnectionStatus: () => "offline",
  useHostRuntimeIsConnected: () => false,
  useHosts: () => [],
}));
vi.mock("@/data/host-query", () => ({ useHostQuery: () => ({ isPending: false }) }));
// Opening a link loads the navigation and plugin stacks, which this harness lacks.
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("./send-output", () => ({ SendOutputButton: () => null }));
vi.mock("@/needs-you/todo-runs", () => ({
  reportTodoRun: vi.fn(),
  findTodoForRun: () => null,
}));

const KEY = "run-1";
const CHAT = { serverId: "host-a", agentId: "agent-1" };
const TARGET = { kind: "offline", serverId: "host-a", hostLabel: "omen" } as CodeRunTarget;
const noop = vi.fn();
/** Longer than the card and the browser take to handle a scroll. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 150));
const ICON = "[data-icon]";
const ICON_SIZE = 14;

// The harness draws an icon as an empty span; here it takes the room the real one takes.
const iconSizes = document.createElement("style");
iconSizes.textContent = `${ICON} { display: block; width: ${ICON_SIZE}px; height: ${ICON_SIZE}px; }`;
document.head.append(iconSizes);

interface ShownCard {
  screen: number;
  /** What the chat or the board leaves of the screen beside the card. */
  inset: number;
  exitCode: number | null;
  durationSeconds: number;
  inDrawer: boolean;
}

function box(element: Element): DOMRect {
  return element.getBoundingClientRect();
}

/** The box of the characters themselves, not of the padded element around them. */
function firstLineOf(element: Element): DOMRect {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getClientRects()[0];
}

function overlaps(left: DOMRect, right: DOMRect): boolean {
  return (
    left.left < right.right - 0.5 &&
    right.left < left.right - 0.5 &&
    left.top < right.bottom - 0.5 &&
    right.top < left.bottom - 0.5
  );
}

async function expectTidyCard(shown: ShownCard): Promise<void> {
  const { screen, inset, exitCode, durationSeconds, inDrawer } = shown;
  await page.viewport(screen, 800);
  rememberCodeRun(KEY, {
    terminalId: "term-1",
    workspaceId: "ws-1",
    command: "echo hi",
    nonce: "paseo-run-abc12345",
    startedAt: 1,
    exitCode,
    durationSeconds,
    stopped: false,
    ...(inDrawer ? { inDrawer: true } : {}),
  });
  setCodeRunLive(KEY, { kind: "output", lines: ["hello"] });
  const frame = document.createElement("div");
  frame.style.width = `${screen - inset}px`;
  document.body.append(frame);
  const { getByTestId, queryByTestId, getByText } = render(
    <CodeRunCard
      tellMarked={false}
      runKey={KEY}
      target={TARGET}
      openTerminal={noop}
      chat={CHAT}
      command="echo hi"
      onClose={noop}
    />,
    { container: frame },
  );
  const card = box(getByTestId("code-run-card"));
  const badge = box(getByText(/^(Running|Stopped|Done|Failed)/).parentElement!);
  const terminal = box(getByTestId("code-run-open-terminal"));
  const close = box(getByTestId("code-run-close"));
  expect(overlaps(badge, terminal)).toBe(false);
  expect(overlaps(badge, close)).toBe(false);
  expect(overlaps(terminal, close)).toBe(false);
  for (const part of [badge, terminal, close]) {
    expect(part.left).toBeGreaterThanOrEqual(card.left);
    expect(part.right).toBeLessThanOrEqual(card.right);
  }
  const status = queryByTestId("code-run-status");
  if (status) expect(box(status.querySelector(ICON)!).width).toBeCloseTo(ICON_SIZE, 0);

  const output = queryByTestId("code-run-output");
  if (output) {
    const line = firstLineOf(output);
    const icon = box(getByTestId("code-run-copy-output").querySelector(ICON)!);
    const middle = (rect: DOMRect) => rect.top + rect.height / 2;
    expect(Math.abs(middle(icon) - middle(line))).toBeLessThanOrEqual(1.5);
  }
  cleanup();
  frame.remove();
  forgetCodeRun(KEY);
}

afterEach(() => {
  cleanup();
  forgetCodeRun(KEY);
});

it("rule: in a Run card's top row nothing lies on anything else, and the copy icon is level with the first line", async () => {
  await assertProperty(
    asyncProperty(
      recordOf({
        screen: integer({ min: 320, max: 1440 }),
        inset: integer({ min: 20, max: 60 }),
        exitCode: constantFrom(null, 0, 1, 127, 130),
        durationSeconds: integer({ min: 0, max: 40_000 }),
        inDrawer: boolean(),
      }),
      expectTidyCard,
    ),
    { numRuns: 25 },
  );
});

it("fits a finished run on the board of a 390 px phone", async () => {
  await expectTidyCard({
    screen: 390,
    inset: 76,
    exitCode: 0,
    durationSeconds: 0,
    inDrawer: true,
  });
});

const linesUpTo = (last: number) => Array.from({ length: last }, (_, at) => `line ${at + 1}`);

it("opens at the newest line and follows it, until he scrolls up to read", async () => {
  await page.viewport(360, 792);
  rememberCodeRun(KEY, {
    terminalId: "term-1",
    workspaceId: "ws-1",
    command: "echo hi",
    nonce: "paseo-run-abc12345",
    startedAt: 1,
    exitCode: null,
    durationSeconds: 0,
    stopped: false,
  });
  const show = (last: number) =>
    act(() => setCodeRunLive(KEY, { kind: "output", lines: linesUpTo(last) }));
  // The lines came before the card: he opened the sheet after the run began.
  show(30);
  // Android may run a scroll before the text has its new height. Then it goes nowhere, and its
  // event says the box is short of the end.
  const goNowhere = function (this: Element) {
    this.dispatchEvent(new Event("scroll"));
  };
  const early = vi.spyOn(Element.prototype, "scroll").mockImplementationOnce(goNowhere);
  const { getByTestId } = render(
    <CodeRunCard
      tellMarked={false}
      runKey={KEY}
      target={TARGET}
      openTerminal={noop}
      chat={CHAT}
      command="echo hi"
      onClose={noop}
    />,
  );
  const scroller = () => {
    let node: Element | null = getByTestId("code-run-output");
    while (node && node.scrollHeight <= node.clientHeight + 1) node = node.parentElement;
    if (!node) throw new Error("the output does not scroll");
    return node;
  };
  const below = () => {
    const view = scroller();
    return Math.round(view.scrollHeight - view.clientHeight - view.scrollTop);
  };
  await expect.poll(below).toBe(0);
  expect(early).toHaveBeenCalled();

  early.mockImplementationOnce(goNowhere);
  show(40);
  await expect.poll(below).toBe(0);
  expect(getByTestId("code-run-output").textContent).toContain("line 40");

  // The card learns where he is from the scroll event.
  const read = new Promise((resolve) => scroller().addEventListener("scroll", resolve));
  scroller().scrollTop = 60;
  await read;
  await settled();
  const long = scroller().scrollHeight;
  show(50);
  await expect.poll(() => scroller().scrollHeight).toBeGreaterThan(long);
  await settled();
  expect(scroller().scrollTop).toBe(60);
  early.mockRestore();
});

it("keeps selected text selected and in place while the command prints more", async () => {
  await page.viewport(360, 792);
  rememberCodeRun(KEY, {
    terminalId: "term-1",
    workspaceId: "ws-1",
    command: "echo hi",
    nonce: "paseo-run-abc12345",
    startedAt: 1,
    exitCode: null,
    durationSeconds: 0,
    stopped: false,
  });
  const print = (...more: string[]) =>
    act(() =>
      setCodeRunLive(KEY, {
        kind: "output",
        lines: [...linesUpTo(30), "Your one-time code: ABCD-1234", ...more],
      }),
    );
  print("Waiting |");
  const { getByTestId, queryByTestId } = render(
    <CodeRunCard
      tellMarked={false}
      runKey={KEY}
      target={TARGET}
      openTerminal={noop}
      chat={CHAT}
      command="echo hi"
      onClose={noop}
    />,
  );
  const output = getByTestId("code-run-output");
  const text = document.createTreeWalker(output, NodeFilter.SHOW_TEXT).nextNode() as Text;
  const range = document.createRange();
  const from = text.data.indexOf("ABCD-1234");
  range.setStart(text, from);
  range.setEnd(text, from + "ABCD-1234".length);
  await act(async () => {
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    await settled();
  });
  const top = range.getBoundingClientRect().top;

  print("Waiting /", ...linesUpTo(20));
  await settled();
  expect(window.getSelection()?.toString()).toBe("ABCD-1234");
  expect(window.getSelection()?.getRangeAt(0).getBoundingClientRect().top).toBe(top);
  expect(output.textContent).toContain("Waiting |");

  await act(async () => {
    getByTestId("code-run-show-new").click();
    await settled();
  });
  expect(output.textContent).toContain("Waiting /");
  expect(queryByTestId("code-run-show-new")).toBeNull();
});
